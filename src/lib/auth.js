import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export const USER_COOKIE = 'ms_session';
export const ADMIN_COOKIE = 'ms_admin';
const LIFETIME_DAYS = { user: 30, admin: 0.5 };

// Tests hash hundreds of times, so they use the cheapest setting.
const COST = config.isTest ? 4 : 12;
export const hashPassword = (password) => bcrypt.hash(password, COST);

// Comparing against a dummy hash keeps the response time the same whether or not the account exists.
const dummyHash = bcrypt.hashSync('not-a-real-password', COST);
export const checkPassword = (password, hash) => bcrypt.compare(password, hash ?? dummyHash).then((ok) => ok && Boolean(hash));

const cookieOptions = { httpOnly: true, sameSite: config.isProduction ? 'none' : 'lax', secure: config.isProduction, path: '/' };

export function startSession(res, kind, account) {
  const days = LIFETIME_DAYS[kind];
  const token = jwt.sign({ sub: String(account._id), v: account.tokenVersion }, config.jwtSecret, {
    audience: kind,
    expiresIn: days * 86_400,
  });
  res.cookie(kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE, token, { ...cookieOptions, maxAge: days * 86_400_000 });
}

export const endSession = (res, kind) => res.clearCookie(kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE, cookieOptions);

export function readToken(token, kind) {
  try {
    return jwt.verify(token, config.jwtSecret, { audience: kind, algorithms: ['HS256'] });
  } catch {
    return null;
  }
}
