import { Router } from 'express';
import { z } from 'zod';
import { isTimezone } from '../lib/dates.js';
import { parse } from '../middleware/index.js';
import { Medicine } from '../models/index.js';
import { createDueNotifications } from '../services/reminders.js';
import { publicUser } from './auth.js';

export const profileRoutes = Router();

const profileSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter your name.').max(80),
    businessName: z.string().trim().max(120),
    businessType: z.enum(['clinic', 'pharmacy', 'nursing_home', 'lab', 'home', 'other']),
    phone: z.string().trim().max(20).regex(/^[+\d\s()-]*$/, 'Enter a valid phone number.'),
    timezone: z.string().refine(isTimezone, 'Choose a valid time zone.'),
  })
  .partial();

profileRoutes.get('/', (req, res) => {
  res.json({ user: publicUser(req.user) });
});

profileRoutes.patch('/', async (req, res) => {
  const body = parse(profileSchema, req.body);
  Object.assign(req.user, body);
  await req.user.save();
  if (body.timezone) {
    await createDueNotifications(req.user, await Medicine.find({ user: req.user._id, status: 'active' }).lean());
  }
  res.json({ user: publicUser(req.user) });
});
