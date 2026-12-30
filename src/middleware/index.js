import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { ADMIN_COOKIE, USER_COOKIE, readToken } from '../lib/auth.js';
import { ApiError } from '../lib/errors.js';
import { can } from '../lib/roles.js';
import { Admin, AuditLog, User } from '../models/index.js';

const signedOut = () => new ApiError(401, 'Please sign in.', 'signed_out');

export async function requireUser(req, res, next) {
  const token = readToken(req.cookies[USER_COOKIE], 'user');
  const user = token && (await User.findById(token.sub));
  if (!user || user.tokenVersion !== token.v) throw signedOut();
  if (user.status !== 'active') throw new ApiError(403, 'This account is suspended. Contact support.', 'suspended');
  if (!user.lastSeenAt || Date.now() - user.lastSeenAt > 3_600_000) {
    await User.updateOne({ _id: user._id }, { $set: { lastSeenAt: new Date() } }, { timestamps: false });
  }
  req.user = user;
  next();
}

export async function requireAdmin(req, res, next) {
  const token = readToken(req.cookies[ADMIN_COOKIE], 'admin');
  const admin = token && (await Admin.findById(token.sub));
  if (!admin || admin.tokenVersion !== token.v || admin.status !== 'active') throw signedOut();
  req.admin = admin;
  next();
}

export const allow = (permission) => (req, res, next) => {
  if (req.admin.mustChangePassword) throw new ApiError(403, 'Choose your own password first.', 'must_change_password');
  if (!can(req.admin.role, permission)) throw new ApiError(403, 'Your role does not allow this.');
  next();
};

export const audit = (req, action, target = '', details = '') =>
  AuditLog.create({ admin: req.admin?._id, adminEmail: req.admin?.email, action, target, details, ip: req.ip });

/** Browsers send Origin on every state-changing request, so a foreign one means another site is calling. */
export function sameOrigin(req, res, next) {
  const origin = req.get('origin');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && !config.clientUrls.includes(origin)) {
    throw new ApiError(403, 'Requests from this address are not allowed.');
  }
  next();
}

export const limit = (max, minutes, options = {}) =>
  rateLimit({
    windowMs: minutes * 60_000,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => config.isTest,
    message: { error: 'Too many attempts. Wait a few minutes and try again.' },
    ...options,
  });

export function parse(schema, value) {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const error = new ApiError(400, issue.message, 'invalid');
  error.field = issue.path.join('.');
  throw error;
}

export const objectId = z.string().regex(/^[0-9a-f]{24}$/i, 'That link is not valid.');

export function handleErrors(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof ApiError) {
    return res.status(error.status).json({ ...(error.extra ?? {}), error: error.message, code: error.code, field: error.field });
  }
  if (error.name === 'MulterError') {
    const message = error.code === 'LIMIT_FILE_SIZE' ? 'Each photo must be under 10 MB.' : 'You can add up to 3 photos.';
    return res.status(400).json({ error: message });
  }
  if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: 'That request could not be read.' });
  console.error(error);
  res.status(500).json({ error: 'Something went wrong on our side. Try again.' });
}
