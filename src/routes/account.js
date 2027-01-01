import { Router } from 'express';
import { z } from 'zod';
import { checkPassword, endSession, hashPassword, startSession } from '../lib/auth.js';
import { createCode, hashCode } from '../lib/crypto.js';
import { isTimezone } from '../lib/dates.js';
import { ApiError, badRequest } from '../lib/errors.js';
import { limit, parse } from '../middleware/index.js';
import { Admin, Medicine, User } from '../models/index.js';
import { isValidEmailAddress, sendCode } from '../services/email.js';
import { accessOf } from '../services/access.js';
import { whatsappNumber } from '../services/whatsapp.js';
import { deleteUserData } from '../services/users.js';
import { createDueNotifications } from '../services/reminders.js';
import { RESEND_COOLDOWN_MS, assertNotLocked, code as otpCode, cooldownSecondsLeft, email as emailSchema, issueCode, newPassword, publicUser, redeemCode } from './auth.js';

export const accountRoutes = Router();
 
const profile = z
  .object({
    name: z.string().trim().min(1, 'Enter your name.').max(80),
    businessName: z.string().trim().max(120),
    businessType: z.enum(['clinic', 'pharmacy', 'nursing_home', 'lab', 'home', 'other']),
    phone: z.string().trim().max(20).regex(/^[+\d\s()-]*$/, 'Enter a valid phone number.'),
    timezone: z.string().refine(isTimezone, 'Choose a valid time zone.'),
    reminders: z.object({
      daysBefore: z
        .array(z.number().int().min(1).max(365))
        .min(1, 'Keep at least one reminder.')
        .max(3, 'Choose up to 3 reminders.')
        .transform((days) => [...new Set(days)].sort((a, b) => b - a)),
      email: z.boolean(),
    }),
  })
  .partial();

accountRoutes.patch('/', async (req, res) => {
  const body = parse(profile, req.body);
  Object.assign(req.user, body);
  await req.user.save();
  if (body.reminders || body.timezone) {
    await createDueNotifications(req.user, await Medicine.find({ user: req.user._id, status: 'active' }).lean());
  }
  res.json({ user: publicUser(req.user) });
});

const confirmPassword = async (req, password) => {
  const user = await User.findById(req.user._id).select('+passwordHash');
  if (!(await checkPassword(password, user.passwordHash))) throw badRequest('Your current password is incorrect.', 'bad_password');
  return user;
};

/** Sends a code to the account's own email, after checking the current password. */
const sendOwnCode = (purpose) => async (req, res) => {
  const body = parse(z.object({ password: z.string().min(1, 'Enter your password.').max(200) }), req.body);
  const user = await User.findById(req.user._id).select('+passwordHash +code');
  if (!(await checkPassword(body.password, user.passwordHash))) {
    throw badRequest('Your current password is incorrect.', 'bad_password');
  }
  assertNotLocked(user);
  const wait = cooldownSecondsLeft(user, purpose);
  if (wait > 0) {
    throw new ApiError(429, `Please wait ${wait}s before asking for another code.`, 'cooldown', { retryAfterSeconds: wait });
  }
  let sent;
  try {
    sent = await issueCode(user, purpose);
  } catch (error) {
    console.error(`OTP email failed (${purpose}):`, error.message);
    throw new ApiError(502, 'Could not send verification email right now. Please try again.', 'email_failed');
  }
  if (!sent) throw new ApiError(503, 'Email service is not configured yet.', 'email_off');
  res.json({ sent: true, email: user.email, retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000) });
};

accountRoutes.post('/password/send-otp', limit(10, 15), sendOwnCode('change_password'));

accountRoutes.post('/password', limit(10, 15), async (req, res) => {
  const body = parse(z.object({ current: z.string().max(200), password: newPassword, code: otpCode }), req.body);
  await confirmPassword(req, body.current);
  const user = await redeemCode(req.user._id, 'change_password', body.code);
  user.passwordHash = await hashPassword(body.password);
  user.tokenVersion += 1;
  await user.save();
  startSession(res, 'user', user);
  res.status(204).end();
});

accountRoutes.post('/email/send-otp', limit(10, 15), async (req, res) => {
  const body = parse(z.object({ email: emailSchema, password: z.string().min(1, 'Enter your password.').max(200) }), req.body);
  const user = await User.findById(req.user._id).select('+passwordHash +code');
  if (!(await checkPassword(body.password, user.passwordHash))) {
    const err = badRequest('Your current password is incorrect.', 'bad_password');
    err.field = 'password';
    throw err;
  }
  if (body.email === user.email) {
    const err = badRequest('That is already your current email.', 'same_email');
    err.field = 'email';
    throw err;
  }
  if (!(await isValidEmailAddress(body.email))) {
    const err = badRequest('Enter a valid, real email address.', 'invalid_email');
    err.field = 'email';
    throw err;
  }
  const [userTaken, adminTaken] = await Promise.all([
    User.exists({ email: body.email }),
    Admin.exists({ email: body.email }),
  ]);
  if (userTaken || adminTaken) {
    const err = new ApiError(409, 'That email is already used by another account.', 'email_taken');
    err.field = 'email';
    throw err;
  }
  assertNotLocked(user);
  const wait = cooldownSecondsLeft(user, 'change_email');
  if (wait > 0) {
    throw new ApiError(429, `Please wait ${wait}s before asking for another code.`, 'cooldown', { retryAfterSeconds: wait });
  }
  const value = createCode();
  user.code = {
    purpose: 'change_email',
    pendingEmail: body.email,
    hash: hashCode(value, user._id),
    expiresAt: new Date(Date.now() + 10 * 60_000),
    attempts: 0,
    sentAt: new Date(),
    lockedUntil: null,
  };
  await user.save();
  let sent;
  try {
    sent = await sendCode({ email: body.email, name: user.name }, value, 'change_email');
  } catch (error) {
    console.error('Change email OTP failed:', error.message);
    throw new ApiError(502, 'Could not send verification email right now. Please try again.', 'email_failed');
  }
  if (!sent) throw new ApiError(503, 'Email service is not configured yet.', 'email_off');
  res.json({ sent: true, email: body.email, retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000) });
});

accountRoutes.post('/email/verify', limit(10, 15), async (req, res) => {
  const body = parse(z.object({ code: otpCode }), req.body);
  const current = await User.findById(req.user._id).select('+code');
  const nextEmail = current?.code?.purpose === 'change_email' ? current.code.pendingEmail : '';
  const user = await redeemCode(req.user._id, 'change_email', body.code);
  if (!nextEmail) throw badRequest('That code is wrong or has expired. Ask for a new one.', 'bad_code');
  const [userTaken, adminTaken] = await Promise.all([
    User.exists({ email: nextEmail, _id: { $ne: user._id } }),
    Admin.exists({ email: nextEmail }),
  ]);
  if (userTaken || adminTaken) throw new ApiError(409, 'That email is already used by another account.', 'email_taken');
  user.email = nextEmail;
  user.emailVerified = true;
  await user.save();
  res.json({ user: publicUser(user) });
});

// ---- Who else gets the reminders ---------------------------------------------------------------

const fieldError = (error, field) => Object.assign(error, { field });
async function assertEmailRoom(user, email) {
  const { reminderEmails } = await accessOf(user);
  const extra = user.extraEmails ?? [];
  if (email === user.email || extra.includes(email)) throw fieldError(badRequest('This address already gets your reminders.'), 'email');
  if (extra.length + 1 >= reminderEmails) throw new ApiError(403, `Your plan allows ${reminderEmails} reminder email${reminderEmails === 1 ? '' : 's'}, counting your own.`, 'email_limit');
}

/** The other person gets a code and passes it on, so nobody is mailed reminders they did not agree to. */
accountRoutes.post('/reminder-emails/send-otp', limit(10, 15), async (req, res) => {
  const { email } = parse(z.object({ email: emailSchema }), req.body);
  const user = await User.findById(req.user._id).select('+code');
  await assertEmailRoom(user, email);
  if (!(await isValidEmailAddress(email))) throw fieldError(badRequest('Enter a valid, real email address.'), 'email');
  assertNotLocked(user);
  const wait = cooldownSecondsLeft(user, 'reminder_email');
  if (wait > 0) throw new ApiError(429, `Please wait ${wait}s before asking for another code.`, 'cooldown', { retryAfterSeconds: wait });
  let sent;
  try {
    sent = await issueCode(user, 'reminder_email', email);
  } catch (error) {
    console.error('Reminder email OTP failed:', error.message);
    throw new ApiError(502, 'Could not send the code right now. Please try again.', 'email_failed');
  }
  if (!sent) throw new ApiError(503, 'Email service is not configured yet.', 'email_off');
  res.json({ sent: true, email, retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000) });
});

accountRoutes.post('/reminder-emails', limit(20, 15), async (req, res) => {
  const body = parse(z.object({ code: otpCode }), req.body);
  const current = await User.findById(req.user._id).select('+code');
  const email = current.code?.purpose === 'reminder_email' ? current.code.pendingEmail : '';
  const user = await redeemCode(req.user._id, 'reminder_email', body.code);
  if (!email) throw badRequest('That code is wrong or has expired. Ask for a new one.', 'bad_code');
  await assertEmailRoom(user, email);
  user.extraEmails = [...(user.extraEmails ?? []), email];
  await user.save();
  res.status(201).json({ emails: user.extraEmails });
});

accountRoutes.delete('/reminder-emails', async (req, res) => {
  const { email } = parse(z.object({ email: z.string().max(200) }), req.body);
  const user = await User.findByIdAndUpdate(req.user._id, { $pull: { extraEmails: email } }, { returnDocument: 'after' });
  res.json({ emails: user.extraEmails ?? [] });
});

accountRoutes.put('/whatsapp', limit(20, 5), async (req, res) => {
  const body = parse(z.object({ on: z.boolean(), number: z.string().trim().max(30).default('') }), req.body);
  const number = body.number ? whatsappNumber(body.number) : '';
  if (number === null || (body.on && !number)) throw fieldError(badRequest('Enter a WhatsApp number, such as 98100 12345.'), 'number');
  // Turning it off always works, also after the plan has ended.
  if (body.on && !(await accessOf(req.user)).whatsapp) throw new ApiError(403, 'Your plan does not include WhatsApp reminders.', 'not_in_plan');
  await User.updateOne({ _id: req.user._id }, { $set: { whatsapp: { on: body.on, number } } });
  res.json({ on: body.on, number });
});

accountRoutes.post('/delete/send-otp', limit(10, 15), sendOwnCode('delete'));

accountRoutes.post('/delete', limit(10, 15), async (req, res) => {
  const body = parse(z.object({ password: z.string().min(1, 'Enter your password.').max(200), code: otpCode }), req.body);
  await confirmPassword(req, body.password);
  await redeemCode(req.user._id, 'delete', body.code);
  await deleteUserData(req.user._id);
  endSession(res, 'user');
  res.status(204).end();
});
