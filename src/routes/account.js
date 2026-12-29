import { Router } from 'express';
import { z } from 'zod';
import { checkPassword, endSession, hashPassword, startSession } from '../lib/auth.js';
import { isTimezone } from '../lib/dates.js';
import { badRequest } from '../lib/errors.js';
import { limit, parse } from '../middleware/index.js';
import { Medicine, User } from '../models/index.js';
import { deleteUserData } from '../services/users.js';
import { createDueNotifications } from '../services/reminders.js';
import { newPassword, publicUser } from './auth.js';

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
        .max(6, 'Choose up to 6 reminders.')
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

accountRoutes.post('/password', limit(10, 15), async (req, res) => {
  const body = parse(z.object({ current: z.string().max(200), password: newPassword }), req.body);
  const user = await confirmPassword(req, body.current);
  user.passwordHash = await hashPassword(body.password);
  user.tokenVersion += 1;
  await user.save();
  startSession(res, 'user', user);
  res.status(204).end();
});

accountRoutes.post('/delete', limit(10, 15), async (req, res) => {
  const body = parse(z.object({ password: z.string().max(200) }), req.body);
  await confirmPassword(req, body.password);
  await deleteUserData(req.user._id);
  endSession(res, 'user');
  res.status(204).end();
});
