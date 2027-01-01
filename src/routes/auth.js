import { Router } from 'express';
import { z } from 'zod';
import { checkPassword, endSession, hashPassword, startSession } from '../lib/auth.js';
import { createCode, hashCode, sameHash } from '../lib/crypto.js';
import { DEFAULT_TIMEZONE, isTimezone } from '../lib/dates.js';
import { ApiError, badRequest } from '../lib/errors.js';
import { audit, limit, parse, requireUser } from '../middleware/index.js';
import { Admin, User } from '../models/index.js';
import { ROLES } from '../lib/roles.js';
import { publicUserPlan } from '../services/billing.js';
import { isValidEmailAddress, sendCode } from '../services/email.js';

export const email = z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'));
export const newPassword = z.string().min(8, 'Use at least 8 characters.').max(72, 'Use 72 characters or fewer.');
export const code = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.');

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
  plan: publicUserPlan(user.plan),
});

const publicAdmin = (admin) => ({
  id: admin._id,
  name: admin.name,
  email: admin.email,
  role: admin.role,
  roleLabel: ROLES[admin.role].label,
  status: admin.status,
  permissions: ROLES[admin.role].permissions,
  mustChangePassword: admin.mustChangePassword,
  lastLoginAt: admin.lastLoginAt,
});

const CODE_LIFETIME_MS = 10 * 60_000;
export const RESEND_COOLDOWN_MS = 45_000;
const MAX_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60_000;

export function cooldownSecondsLeft(user, purpose) {
  if (user?.code?.purpose !== purpose || !user.code.sentAt) return 0;
  const elapsed = Date.now() - new Date(user.code.sentAt).getTime();
  return elapsed >= 0 && elapsed < RESEND_COOLDOWN_MS ? Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000) : 0;
}

export function assertNotLocked(user) {
  const lockedUntil = user?.code?.lockedUntil ? new Date(user.code.lockedUntil) : null;
  if (lockedUntil && lockedUntil > new Date()) {
    const mins = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60_000));
    throw new ApiError(429, `Too many wrong attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, 'otp_locked');
  }
}

/** Saves a new 6-digit OTP and sends it via Brevo. Returns false when email is not set up. */
export async function issueCode(user, purpose, otherEmail) {
  const value = createCode();
  user.code = {
    purpose,
    ...(otherEmail && { pendingEmail: otherEmail }),
    hash: hashCode(value, user._id),
    expiresAt: new Date(Date.now() + CODE_LIFETIME_MS),
    attempts: 0,
    sentAt: new Date(),
    lockedUntil: null,
  };
  await user.save();
  return sendCode(otherEmail ? { email: otherEmail } : user, value, purpose);
}

/** Counts attempts atomically before comparing, and locks for 15 minutes after 5 wrong guesses. */
export async function redeemCode(userId, purpose, value) {
  if (!userId) throw badRequest('That code is wrong or has expired. Ask for a new one.', 'bad_code');
  const existing = await User.findById(userId).select('+code');
  if (!existing) throw badRequest('That code is wrong or has expired. Ask for a new one.', 'bad_code');
  assertNotLocked(existing);

  const user = await User.findOneAndUpdate(
    {
      _id: userId,
      'code.purpose': purpose,
      'code.expiresAt': { $gt: new Date() },
      'code.attempts': { $lt: MAX_ATTEMPTS },
    },
    { $inc: { 'code.attempts': 1 } },
    { returnDocument: 'after' },
  ).select('+code');

  if (!user) throw badRequest('That code is wrong or has expired. Ask for a new one.', 'bad_code');

  if (!sameHash(user.code.hash, hashCode(value, user._id))) {
    const remaining = MAX_ATTEMPTS - user.code.attempts;
    if (remaining <= 0) {
      user.code.lockedUntil = new Date(Date.now() + LOCK_DURATION_MS);
      await user.save();
      throw new ApiError(429, 'Too many wrong attempts. Try again in 15 minutes.', 'otp_locked');
    }
    await user.save();
    throw badRequest(`Wrong code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`, 'bad_code');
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
  if (!(await isValidEmailAddress(body.email))) {
    const err = badRequest('Enter a valid, real email address.', 'invalid_email');
    err.field = 'email';
    throw err;
  }

  if (await Admin.exists({ email: body.email })) {
    throw new ApiError(409, 'An account with this email already exists. Sign in instead.', 'email_taken');
  }

  const { password, ...details } = body;
  let user;
  try {
    user = await User.create({
      ...details,
      passwordHash: await hashPassword(password),
      emailVerified: false,
      lastSeenAt: new Date(),
    });
  } catch (error) {
    if (error.code === 11000) throw new ApiError(409, 'An account with this email already exists. Sign in instead.', 'email_taken');
    throw error;
  }

  // Send OTP via Brevo; roll back creation if Brevo refuses the email (DCRUST pattern).
  let sent;
  try {
    sent = await issueCode(user, 'verify');
  } catch (error) {
    console.error('Verification email failed:', error.message);
    await User.deleteOne({ _id: user._id });
    throw new ApiError(502, 'Could not send verification email right now. Please try again.', 'email_failed');
  }

  // No admin approval required: as soon as the user enters the OTP, they are signed in immediately.
  if (!sent) {
    throw new ApiError(503, 'Email verification service is not configured yet.', 'email_off');
  }

  res.status(201).json({
    requiresVerification: true,
    email: user.email,
    retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000),
    message: 'Account created. Enter the 6-digit code sent to your email.',
  });
});

authRoutes.post('/login', strict, async (req, res) => {
  const body = parse(z.object({ email, password: z.string().min(1, 'Enter your password.').max(200) }), req.body);
  const [admin, user] = await Promise.all([
    Admin.findOne({ email: body.email }).select('+passwordHash'),
    User.findOne({ email: body.email }).select('+passwordHash +code'),
  ]);

  // Unified login: if this matches an admin account, start an admin session and send them to /admin.
  if (admin && (await checkPassword(body.password, admin.passwordHash))) {
    if (admin.status !== 'active') {
      await audit(req, 'Failed sign-in', body.email);
      throw new ApiError(403, 'This account is suspended. Contact support.', 'suspended');
    }
    admin.lastLoginAt = new Date();
    await admin.save();
    req.admin = admin;
    await audit(req, 'Signed in');
    startSession(res, 'admin', admin);
    return res.json({ role: 'admin', admin: publicAdmin(admin), redirectTo: '/admin' });
  }

  if (!(await checkPassword(body.password, user?.passwordHash))) throw new ApiError(401, 'Email or password is incorrect.', 'bad_login');
  if (user.status !== 'active') throw new ApiError(403, 'This account is suspended. Contact support.', 'suspended');

  // Password is valid, now require email OTP verification before creating a session (no admin approval needed).
  if (!user.emailVerified) {
    assertNotLocked(user);
    const wait = cooldownSecondsLeft(user, 'verify');
    if (wait === 0) {
      try {
        const sent = await issueCode(user, 'verify');
        if (!sent) throw new ApiError(503, 'Email verification service is not configured yet.', 'email_off');
      } catch (error) {
        if (error instanceof ApiError) throw error;
        console.error('Login verification email failed:', error.message);
        throw new ApiError(502, 'Could not send verification email. Please try again.', 'email_failed');
      }
    }
    throw new ApiError(
      403,
      wait > 0
        ? `Please verify your email first. Enter the code sent to your inbox (resend in ${wait}s).`
        : 'Please verify your email first. A new 6-digit code has been sent to your inbox.',
      'unverified',
      { email: user.email, retryAfterSeconds: wait > 0 ? wait : Math.ceil(RESEND_COOLDOWN_MS / 1000) },
    );
  }

  startSession(res, 'user', user);
  res.json({ role: 'user', user: publicUser(user), redirectTo: '/shelf' });
});

authRoutes.post('/logout', (req, res) => {
  endSession(res, 'user');
  res.status(204).end();
});

authRoutes.get('/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

async function handleResend(user) {
  if (user.emailVerified) throw badRequest('Your email is already confirmed.');
  assertNotLocked(user);
  const wait = cooldownSecondsLeft(user, 'verify');
  if (wait > 0) {
    throw new ApiError(429, `Please wait ${wait}s before asking for another code.`, 'cooldown', { retryAfterSeconds: wait });
  }
  let sent;
  try {
    sent = await issueCode(user, 'verify');
  } catch (error) {
    console.error('Verification email failed:', error.message);
    throw new ApiError(502, 'The email could not be sent. Try again in a few minutes.');
  }
  if (!sent) throw new ApiError(503, 'Email is not set up on this site yet.', 'email_off');
  return { sent: true, retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000) };
}

authRoutes.post('/resend-otp', strict, async (req, res) => {
  const body = parse(z.object({ email }), req.body);
  const user = await User.findOne({ email: body.email, status: 'active' }).select('+code');
  if (!user || user.emailVerified) {
    return res.json({ sent: true, retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000) });
  }
  res.json(await handleResend(user));
});

authRoutes.post('/verify/send', strict, requireUser, async (req, res) => {
  const user = await User.findById(req.user._id).select('+code');
  res.json(await handleResend(user));
});

// Public OTP verification after register or unverified login — immediately signs the user in (no admin approval).
authRoutes.post('/verify-otp', strict, async (req, res) => {
  const body = parse(z.object({ email, code }), req.body);
  const found = await User.findOne({ email: body.email, status: 'active' });
  const user = await redeemCode(found?._id ?? null, 'verify', body.code);
  user.emailVerified = true;
  user.lastSeenAt = new Date();
  await user.save();
  startSession(res, 'user', user);
  res.json({ user: publicUser(user), message: 'Email verified successfully.' });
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
  if (!(await isValidEmailAddress(body.email))) {
    const err = badRequest('Enter a valid email address.', 'invalid_email');
    err.field = 'email';
    throw err;
  }
  const user = await User.findOne({ email: body.email, status: 'active' }).select('+code');
  // Do not waste Brevo emails when no active account exists for this address.
  if (!user) {
    const err = new ApiError(404, 'This email does not exist.', 'email_not_found');
    err.field = 'email';
    throw err;
  }
  assertNotLocked(user);
  const wait = cooldownSecondsLeft(user, 'reset');
  if (wait > 0) {
    throw new ApiError(429, `Please wait ${wait}s before asking for another code.`, 'cooldown', { retryAfterSeconds: wait });
  }
  let sent;
  try {
    sent = await issueCode(user, 'reset');
  } catch (error) {
    console.error('Reset email failed:', error.message);
    throw new ApiError(502, 'Could not send reset email right now. Please try again.', 'email_failed');
  }
  if (!sent) throw new ApiError(503, 'Email service is not configured yet.', 'email_off');
  res.json({ sent: true, retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000) });
});

authRoutes.post('/reset', strict, async (req, res) => {
  const body = parse(z.object({ email, code, password: newPassword }), req.body);
  const found = await User.findOne({ email: body.email, status: 'active' });
  const user = await redeemCode(found?._id ?? null, 'reset', body.code);
  user.passwordHash = await hashPassword(body.password);
  user.tokenVersion += 1;
  user.emailVerified = true;
  user.lastSeenAt = new Date();
  await user.save();
  startSession(res, 'user', user);
  res.json({ user: publicUser(user) });
});
