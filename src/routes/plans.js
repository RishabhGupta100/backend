import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { limit, objectId, parse } from '../middleware/index.js';
import { Payment, Plan, User } from '../models/index.js';
import { accessOf, planAccess, shelfCount } from '../services/access.js';
import { checkout, publicPayment, quote, settleOrders } from '../services/billing.js';
import { loadIntegration } from '../services/integrations.js';
import { loadWhatsApp } from '../services/whatsapp.js';
import { publicUser } from './auth.js';

/** The user's side of plans: see them, pay for one, and see what was paid. */
export const planRoutes = Router();

const perUser = { keyGenerator: (req) => String(req.user._id) };
const choice = z.object({ plan: objectId, months: z.number().int(), coupon: z.string().trim().max(30).default('') });

planRoutes.get('/', async (req, res) => {
  const [plans, payments, keys] = await Promise.all([
    Plan.find({ active: true }).sort({ position: 1, createdAt: 1 }).lean(),
    Payment.find({ user: req.user._id, status: 'paid' }).sort({ paidAt: -1 }).limit(20).lean(),
    loadIntegration('razorpay'),
  ]);
  res.json({
    plans: plans.map(({ _id, name, description, features, badge, prices, ...plan }) => ({ id: _id, name, description, features, badge, prices, ...planAccess(plan) })),
    payments: payments.map(publicPayment),
    canPay: Boolean(keys),
  });
});

/** What this user may do, and how much of it is used. */
planRoutes.get('/access', async (req, res) => {
  const { user } = req;
  const [access, used, whatsapp] = await Promise.all([accessOf(user), shelfCount(user), loadWhatsApp()]);
  res.json({
    shelf: { used, limit: access.shelfLimit },
    emails: { limit: access.reminderEmails, extra: user.extraEmails ?? [] },
    whatsapp: { allowed: access.whatsapp, ready: Boolean(whatsapp), on: user.whatsapp?.on ?? false, number: user.whatsapp?.number ?? '' },
  });
});

planRoutes.post('/quote', limit(30, 5, perUser), async (req, res) => {
  const { base, amount, coupon } = await quote(req.user, parse(choice, req.body));
  res.json({ base: base / 100, amount: amount / 100, coupon: coupon?.code ?? '' });
});

planRoutes.post('/checkout', limit(15, 5, perUser), async (req, res) => {
  // The total the user saw. They are never charged another one.
  const body = parse(choice.extend({ amount: z.number().min(0) }), req.body);
  const origin = req.get('origin');
  const siteUrl = config.clientUrls.includes(origin) ? origin : config.clientUrl;
  const result = await checkout(req.user, { ...body, amount: Math.round(body.amount * 100) }, siteUrl);
  res.json({ ...result, ...(result.done && { user: publicUser(await User.findById(req.user._id)) }) });
});

/** Called when the user comes back from Razorpay. */
planRoutes.post('/confirm', limit(40, 5, perUser), async (req, res) => {
  await settleOrders(req.user._id);
  const [user, last] = await Promise.all([User.findById(req.user._id), Payment.findOne({ user: req.user._id }).sort({ createdAt: -1 }).lean()]);
  res.json({ user: publicUser(user), status: last ? (last.status === 'paid' && !last.granted ? 'pending' : last.status) : 'none' });
});
