import { Router } from 'express';
import { z } from 'zod';
import { checkPassword, endSession, hashPassword, startSession } from '../lib/auth.js';
import { createCode, hashCode, sameHash } from '../lib/crypto.js';
import { DEFAULT_TIMEZONE, isTimezone } from '../lib/dates.js';
import { ApiError, badRequest } from '../lib/errors.js';
import { limit, parse, requireUser } from '../middleware/index.js';
import { User } from '../models/index.js';
import { sendCode } from '../services/email.js';

export const email = z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'));
export const newPassword = z.string().min(8, 'Use at least 8 characters.').max(72, 'Use 72 characters or fewer.');
const code = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.');

export const publicUser = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  businessName: user.businessName,
  businessType: user.businessType,
  phone: user.phone,
  timezone: user.timezone,
  emailVerified: user.emailVerified,
  reminders: user.reminders,
});

const CODE_LIFETIME = 15 * 60_000;

/** Saves a new code and emails it. Returns false when email is not set up. */
async function issueCode(user, purpose) {
  const value = createCode();
  user.code = { purpose, hash: hashCode(value, user._id), expiresAt: new Date(Date.now() + CODE_LIFETIME), attempts: 0, sentAt: new Date() };
  await user.save();
  return sendCode(user, value, purpose);
}

/** Counts the attempt before comparing, so parallel guesses cannot get past the limit. */
async function redeemCode(userId, purpose, value) {
  const user = await User.findOneAndUpdate(
    { _id: userId, 'code.purpose': purpose, 'code.expiresAt': { $gt: new Date() }, 'code.attempts': { $lt: 5 } },
    { $inc: { 'code.attempts': 1 } },
    { returnDocument: 'after' },
  ).select('+code');
  if (!user || !sameHash(user.code.hash, hashCode(value, user._id))) {
    throw badRequest('That code is wrong or has expired. Ask for a new one.', 'bad_code');
  }
  user.code = undefined;
  return user;
}

export const authRoutes = Router();
const strict = limit(20, 15);

authRoutes.post('/register', strict, async (req, res) => {
  const body = parse(
    z.object({
      name: z.string().trim().min(1, 'Enter your name.').max(80),
      businessName: z.string().trim().max(120).default(''),
      email,
      password: newPassword,
      timezone: z.string().refine(isTimezone).catch(DEFAULT_TIMEZONE),
    }),
    req.body,
  );
  const { password, ...details } = body;
  let user;
  try {
    user = await User.create({ ...details, passwordHash: await hashPassword(password), lastSeenAt: new Date() });
  } catch (error) {
    if (error.code === 11000) throw new ApiError(409, 'An account with this email already exists. Sign in instead.', 'email_taken');
    throw error;
  }
  // A failed email must not block sign-up. The code can be requested again from the app.
  await issueCode(user, 'verify').catch((error) => console.error('Verification email failed:', error.message));
  startSession(res, 'user', user);
  res.status(201).json({ user: publicUser(user) });
});

authRoutes.post('/login', strict, async (req, res) => {
  const body = parse(z.object({ email, password: z.string().min(1, 'Enter your password.').max(200) }), req.body);
  const user = await User.findOne({ email: body.email }).select('+passwordHash');
  if (!(await checkPassword(body.password, user?.passwordHash))) throw new ApiError(401, 'Email or password is incorrect.', 'bad_login');
  if (user.status !== 'active') throw new ApiError(403, 'This account is suspended. Contact support.', 'suspended');
  startSession(res, 'user', user);
  res.json({ user: publicUser(user) });
});

authRoutes.post('/logout', (req, res) => {
  endSession(res, 'user');
  res.status(204).end();
});

authRoutes.get('/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

authRoutes.post('/verify/send', strict, requireUser, async (req, res) => {
  if (req.user.emailVerified) throw badRequest('Your email is already confirmed.');
  const user = await User.findById(req.user._id).select('+code');
  if (user.code?.purpose === 'verify' && Date.now() - user.code.sentAt < 45_000) {
    throw new ApiError(429, 'A code was just sent. Wait a moment before asking for another.');
  }
  let sent;
  try {
    sent = await issueCode(user, 'verify');
  } catch (error) {
    console.error('Verification email failed:', error.message);
    throw new ApiError(502, 'The email could not be sent. Try again in a few minutes.');
  }
  if (!sent) throw new ApiError(503, 'Email is not set up on this site yet. Your in-app reminders still work.', 'email_off');
  res.json({ sent: true });
});

authRoutes.post('/verify', strict, requireUser, async (req, res) => {
  const body = parse(z.object({ code }), req.body);
  const user = await redeemCode(req.user._id, 'verify', body.code);
  user.emailVerified = true;
  await user.save();
  res.json({ user: publicUser(user) });
});

authRoutes.post('/forgot', strict, async (req, res) => {
  const body = parse(z.object({ email }), req.body);
  const user = await User.findOne({ email: body.email, status: 'active' }).select('+code');
  const justSent = user?.code?.purpose === 'reset' && Date.now() - user.code.sentAt < 45_000;
  // Not awaited: neither the answer nor its timing should reveal whether the account exists.
  if (user && !justSent) issueCode(user, 'reset').catch((error) => console.error('Reset email failed:', error.message));
  res.json({ sent: true });
});

authRoutes.post('/reset', strict, async (req, res) => {
  const body = parse(z.object({ email, code, password: newPassword }), req.body);
  const found = await User.findOne({ email: body.email, status: 'active' });
  const user = await redeemCode(found?._id ?? null, 'reset', body.code);
  user.passwordHash = await hashPassword(body.password);
  user.tokenVersion += 1;
  user.emailVerified = true;
  await user.save();
  startSession(res, 'user', user);
  res.json({ user: publicUser(user) });
});
