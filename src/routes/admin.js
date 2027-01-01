import { Router } from 'express';
import { z } from 'zod';
import { checkPassword, endSession, hashPassword, startSession } from '../lib/auth.js';
import { createTemporaryPassword } from '../lib/crypto.js';
import { addDays, isRealDate, todayIn } from '../lib/dates.js';
import { ApiError, badRequest, notFound } from '../lib/errors.js';
import { ROLES } from '../lib/roles.js';
import { allow, audit, limit, objectId, parse, requireAdmin } from '../middleware/index.js';
import { Admin, Allowance, AuditLog, Coupon, MAX_SHELF, Medicine, Notification, PLAN_MONTHS, Payment, Plan, Scan, User } from '../models/index.js';
import { freeAccess, planAccess } from '../services/access.js';
import { publicPayment, publicUserPlan, setUserPlan } from '../services/billing.js';
import { checkIntegration, describeIntegrations, getProvider, listModels, removeIntegration, saveIntegration } from '../services/integrations.js';
import { sendTestEmail, testEmailConnection } from '../services/email.js';
import { runReminders } from '../services/reminders.js';
import { deleteUserData } from '../services/users.js';
import { email } from './auth.js';

export const adminRoutes = Router();
const PAGE_SIZE = 25;
const adminPassword = z.string().min(10, 'Use at least 10 characters.').max(72, 'Use 72 characters or fewer.');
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
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pageQuery = z.object({ page: z.coerce.number().int().min(1).max(10_000).catch(1) });

// ---- Session -----------------------------------------------------------------------------------

adminRoutes.post('/login', limit(10, 15), async (req, res) => {
  const body = parse(z.object({ email, password: z.string().min(1, 'Enter your password.').max(200) }), req.body);
  const admin = await Admin.findOne({ email: body.email }).select('+passwordHash');
  const ok = await checkPassword(body.password, admin?.passwordHash);
  if (!ok || admin.status !== 'active') {
    await audit(req, 'Failed sign-in', body.email);
    throw new ApiError(401, 'Email or password is incorrect.', 'bad_login');
  }
  admin.lastLoginAt = new Date();
  await admin.save();
  req.admin = admin;
  await audit(req, 'Signed in');
  startSession(res, 'admin', admin);
  res.json({ admin: publicAdmin(admin) });
});

adminRoutes.post('/logout', (req, res) => {
  endSession(res, 'admin');
  res.status(204).end();
});

adminRoutes.use(requireAdmin);

adminRoutes.get('/me', (req, res) => res.json({ admin: publicAdmin(req.admin) }));

adminRoutes.post('/password', limit(10, 15), async (req, res) => {
  const body = parse(z.object({ current: z.string().max(200), password: adminPassword }), req.body);
  const admin = await Admin.findById(req.admin._id).select('+passwordHash');
  if (!(await checkPassword(body.current, admin.passwordHash))) throw badRequest('Your current password is incorrect.');
  if (body.current === body.password) throw badRequest('Choose a password you have not used here before.');
  admin.passwordHash = await hashPassword(body.password);
  admin.mustChangePassword = false;
  admin.tokenVersion += 1;
  await admin.save();
  await audit(req, 'Changed own password');
  startSession(res, 'admin', admin);
  res.json({ admin: publicAdmin(admin) });
});

// ---- Overview ----------------------------------------------------------------------------------

adminRoutes.get('/overview', allow('overview.read'), async (req, res) => {
  const DAYS = 30;
  const today = todayIn();
  const from = addDays(today, -(DAYS - 1));
  const since = new Date(`${from}T00:00:00+05:30`);
  const perDay = (collection) =>
    collection.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } }, count: { $sum: 1 } } },
    ]);
  const [users, activeUsers, newUsers, medicines, expired, expiring, scans, scansByDay, usersByDay, emails, integrations] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ lastSeenAt: { $gte: since } }),
    User.countDocuments({ createdAt: { $gte: since } }),
    Medicine.countDocuments({ status: 'active' }),
    Medicine.countDocuments({ status: 'active', expiryDate: { $lt: today } }),
    Medicine.countDocuments({ status: 'active', expiryDate: { $gte: today, $lt: addDays(today, 30) } }),
    Scan.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          failed: { $sum: { $cond: [{ $gt: ['$error', null] }, 1, 0] } },
          unclear: { $sum: { $cond: ['$lowConfidence', 1, 0] } },
          tokens: { $sum: { $add: ['$inputTokens', '$outputTokens'] } },
        },
      },
    ]),
    perDay(Scan),
    perDay(User),
    Notification.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$email.status', count: { $sum: 1 } } }]),
    describeIntegrations(),
  ]);
  const lookup = (rows) => new Map(rows.map((row) => [row._id, row.count]));
  const scanMap = lookup(scansByDay);
  const userMap = lookup(usersByDay);
  const emailMap = lookup(emails);
  const { _id, ...scanTotals } = scans[0] ?? { total: 0, failed: 0, unclear: 0, tokens: 0 };
  res.json({
    users: { total: users, active: activeUsers, new: newUsers },
    medicines: { total: medicines, expired, expiring },
    scans: scanTotals,
    emails: { sent: emailMap.get('sent') ?? 0, failed: emailMap.get('failed') ?? 0 },
    daily: Array.from({ length: DAYS }, (_, index) => {
      const date = addDays(from, index);
      return { date, scans: scanMap.get(date) ?? 0, users: userMap.get(date) ?? 0 };
    }),
    setup: integrations.filter((item) => !item.planned && !item.optional && !(item.hasSecret && item.enabled)).map((item) => ({ id: item.id, name: item.name, purpose: item.purpose })),
  });
});

// ---- Users -------------------------------------------------------------------------------------

const listedUser = (user, medicines = 0) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  businessName: user.businessName,
  businessType: user.businessType,
  phone: user.phone,
  status: user.status,
  emailVerified: user.emailVerified,
  reminders: user.reminders,
  timezone: user.timezone,
  scansThisMonth: user.scanUsage.month === todayIn(user.timezone).slice(0, 7) ? user.scanUsage.count : 0,
  medicines,
  plan: publicUserPlan(user.plan),
  lastSeenAt: user.lastSeenAt,
  createdAt: user.createdAt,
});

adminRoutes.get('/users', allow('users.read'), async (req, res) => {
  const { page, search, status } = parse(
    pageQuery.extend({ search: z.string().trim().max(100).catch(''), status: z.enum(['active', 'suspended', '']).catch('') }),
    req.query,
  );
  const filter = {};
  if (status) filter.status = status;
  if (search) {
    const pattern = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: pattern }, { email: pattern }, { businessName: pattern }];
  }
  const [total, users] = await Promise.all([
    User.countDocuments(filter),
    User.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
  ]);
  const counts = await Medicine.aggregate([
    { $match: { user: { $in: users.map((user) => user._id) }, status: 'active' } },
    { $group: { _id: '$user', count: { $sum: 1 } } },
  ]);
  const countMap = new Map(counts.map((row) => [String(row._id), row.count]));
  res.json({ total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), users: users.map((user) => listedUser(user, countMap.get(String(user._id)))) });
});

const findUser = async (req) => {
  const user = await User.findById(parse(objectId, req.params.id));
  if (!user) throw notFound('User');
  return user;
};

adminRoutes.patch('/users/:id', allow('users.manage'), async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['active', 'suspended']) }), req.body);
  const user = await findUser(req);
  user.status = status;
  if (status === 'suspended') user.tokenVersion += 1;
  await user.save();
  await audit(req, status === 'suspended' ? 'Suspended user' : 'Reactivated user', user.email);
  res.json({ user: listedUser(user, await Medicine.countDocuments({ user: user._id, status: 'active' })) });
});

const endDate = z.string().refine(isRealDate, 'Choose a real date.');
adminRoutes.put('/users/:id/plan', allow('users.manage'), async (req, res) => {
  const body = parse(
    z.union([
      z.object({ plan: z.null() }),
      z.object({ plan: objectId, endsOn: endDate.refine((date) => date <= addDays(todayIn(), 3660), 'Choose a date in the next 10 years.') }),
      z.object({ plan: objectId, months: z.number().refine((months) => PLAN_MONTHS.includes(months)) }),
    ], 'Choose a plan, and how long it lasts.'),
    req.body,
  );
  const before = await findUser(req);
  const user = await setUserPlan(before, body);
  if (!user) throw notFound('User');
  const text = (plan) => (plan ? `${plan.name} until ${todayIn(undefined, plan.endsAt)}` : 'No plan');
  await audit(req, 'Changed user plan', user.email, `${text(before.plan)} → ${text(user.plan)}`);
  res.json({ user: listedUser(user, await Medicine.countDocuments({ user: user._id, status: 'active' })) });
});

adminRoutes.get('/users/:id/payments', allow('users.read'), async (req, res) => {
  const payments = await Payment.find({ user: parse(objectId, req.params.id), status: 'paid' }).sort({ paidAt: -1 }).limit(20).lean();
  res.json({ payments: payments.map(publicPayment) });
});

adminRoutes.delete('/users/:id', allow('users.delete'), async (req, res) => {
  const { confirmEmail } = parse(z.object({ confirmEmail: z.string() }), req.body);
  const user = await findUser(req);
  if (confirmEmail.trim().toLowerCase() !== user.email) throw badRequest('Type the user’s email exactly to confirm.');
  await deleteUserData(user._id);
  await audit(req, 'Deleted user', user.email);
  res.status(204).end();
});

// ---- Integrations ------------------------------------------------------------------------------

adminRoutes.get('/integrations', allow('integrations.read'), async (req, res) => res.json({ integrations: await describeIntegrations() }));

async function confirmAdminPassword(req, password) {
  if (!password) throw badRequest('Enter your admin password to confirm.');
  const admin = await Admin.findById(req.admin._id).select('+passwordHash');
  if (!(await checkPassword(password, admin?.passwordHash))) throw badRequest('Your admin password is incorrect.');
}

adminRoutes.put('/integrations/:id', allow('integrations.manage'), async (req, res) => {
  const { name } = getProvider(req.params.id);
  const body = parse(
    z.object({
      settings: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
      secret: z.string().trim().max(1000).optional(),
      enabled: z.boolean().default(true),
      password: z.string().max(200).optional(),
    }),
    req.body,
  );
  // LookBuy pattern: changing or replacing keys requires confirming your admin password.
  if (body.password !== undefined || body.secret) {
    await confirmAdminPassword(req, body.password);
  }
  await saveIntegration(req.params.id, { settings: body.settings, secret: body.secret, enabled: body.enabled });
  await audit(req, 'Updated integration', name, `${body.secret ? 'Key replaced' : 'Settings only'}, turned ${body.enabled ? 'on' : 'off'}`);
  res.json({ integrations: await describeIntegrations() });
});

adminRoutes.delete('/integrations/:id', allow('integrations.manage'), async (req, res) => {
  const { name } = getProvider(req.params.id);
  const { password } = parse(z.object({ password: z.string().min(1, 'Enter your admin password to confirm.').max(200) }), req.body);
  await confirmAdminPassword(req, password);
  await removeIntegration(req.params.id);
  await audit(req, 'Removed integration key', name);
  res.json({ integrations: await describeIntegrations() });
});

adminRoutes.post('/integrations/brevo/test-email', allow('integrations.manage'), limit(10, 5), async (req, res) => {
  const body = parse(z.object({ email }), req.body);
  try {
    await sendTestEmail(body.email, req.admin.name);
    await audit(req, 'Sent test email', 'Brevo', body.email);
    res.json({ ok: true, message: `Test email sent to ${body.email}.` });
  } catch (error) {
    throw badRequest(error.message);
  }
});

adminRoutes.get('/integrations/:id/models', allow('integrations.manage'), async (req, res) => {
  res.json({ models: await listModels(req.params.id) });
});

adminRoutes.post('/integrations/:id/check', allow('integrations.manage'), limit(20, 5), async (req, res) => {
  res.json({ check: await checkIntegration(req.params.id) });
});

adminRoutes.get('/email-health', allow('integrations.read'), async (req, res) => {
  res.json(await testEmailConnection());
});

adminRoutes.post('/reminders/run', allow('integrations.manage'), limit(5, 5), async (req, res) => {
  const summary = await runReminders();
  await audit(req, 'Ran reminders by hand', '', `${summary.notifications} notifications, ${summary.emails} emails, ${summary.whatsapp} WhatsApp messages`);
  res.json({ summary });
});

// ---- Plans -------------------------------------------------------------------------------------

const rupees = z.number('Enter an amount.').min(0, 'Enter 0 or more.').max(1_000_000, 'Enter 10,00,000 or less.').refine((value) => Number(value.toFixed(2)) === value, 'Use at most 2 decimal places.');
const allowances = {
  shelfLimit: z.number('Enter how many medicines fit.').int('Enter a whole number.').min(1, 'Enter 1 or more.').max(MAX_SHELF, `Enter ${MAX_SHELF} or less.`),
  reminderEmails: z.number('Enter how many emails.').int('Enter a whole number.').min(1, 'Enter 1 or more.').max(20, 'Enter 20 or less.'),
  whatsapp: z.boolean(),
};
const planSchema = z.object({
  shelfLimit: allowances.shelfLimit.default(MAX_SHELF),
  reminderEmails: allowances.reminderEmails.default(1),
  whatsapp: allowances.whatsapp.default(false),
  name: z.string().trim().min(1, 'Enter the plan name.').max(60),
  description: z.string().trim().max(300).default(''),
  features: z.array(z.string().trim().min(1).max(120, 'Keep each feature under 120 characters.')).max(20, 'Add up to 20 features.').default([]),
  badge: z.string().trim().max(24).default(''),
  prices: z
    .array(
      z.object({ months: z.number().refine((months) => PLAN_MONTHS.includes(months), 'Choose 1, 3, 6 or 12 months.'), price: rupees, oldPrice: rupees.nullable().default(null) })
        .refine(({ price, oldPrice }) => oldPrice === null || oldPrice > price, 'The old price must be more than the price.'),
    )
    .min(1, 'Enter a price for at least one duration.')
    .refine((prices) => new Set(prices.map(({ months }) => months)).size === prices.length, 'Enter each duration once.')
    .transform((prices) => prices.sort((a, b) => a.months - b.months)),
  active: z.boolean().default(false),
  position: z.number('Enter a position.').int('Enter a whole number.').min(1, 'Enter 1 or more.').max(999).default(1),
});
const publicPlan = ({ _id, name, description, features, badge, prices, active, position, shelfLimit, reminderEmails, whatsapp }) => ({ id: _id, name, description, features, badge, prices, active, position, ...planAccess({ shelfLimit, reminderEmails, whatsapp }) });
const accessSummary = ({ shelfLimit, reminderEmails, whatsapp }) => `${shelfLimit} medicines, ${reminderEmails} email${reminderEmails === 1 ? '' : 's'}${whatsapp ? ', WhatsApp' : ''}`;
const savePlan = async (plan) => {
  try {
    return await plan.save();
  } catch (error) {
    if (error.code === 11000) throw Object.assign(new ApiError(409, 'Another plan already has this name.'), { field: 'name' });
    throw error;
  }
};
const findPlan = async (req) => {
  const plan = await Plan.findById(parse(objectId, req.params.id));
  if (!plan) throw notFound('Plan');
  return plan;
};
const planSummary = ({ active, prices, shelfLimit, reminderEmails, whatsapp }) => `${active ? 'Active' : 'Off'}. ${accessSummary({ shelfLimit, reminderEmails, whatsapp })}. ${prices.map(({ months, price }) => `${months} mo: ₹${price}`).join(', ')}`;

adminRoutes.get('/plans', allow('plans.manage'), async (req, res) => {
  const plans = await Plan.find().sort({ position: 1, createdAt: 1 }).lean();
  res.json({ plans: plans.map(publicPlan), free: await freeAccess() });
});

/** What people without a plan may do. */
adminRoutes.put('/free-plan', allow('plans.manage'), async (req, res) => {
  const body = parse(z.object(allowances), req.body);
  await Allowance.findByIdAndUpdate('free', { $set: body }, { upsert: true });
  await audit(req, 'Changed free limits', '', accessSummary(body));
  res.json({ free: await freeAccess() });
});

adminRoutes.post('/plans', allow('plans.manage'), async (req, res) => {
  const plan = await savePlan(new Plan(parse(planSchema, req.body)));
  await audit(req, 'Created plan', plan.name, planSummary(plan));
  res.status(201).json({ plan: publicPlan(plan) });
});

adminRoutes.put('/plans/:id', allow('plans.manage'), async (req, res) => {
  const body = parse(planSchema, req.body);
  const plan = await findPlan(req);
  plan.set(body);
  await savePlan(plan);
  await audit(req, 'Changed plan', plan.name, planSummary(plan));
  res.json({ plan: publicPlan(plan) });
});

adminRoutes.delete('/plans/:id', allow('plans.manage'), async (req, res) => {
  const plan = await findPlan(req);
  const users = await User.countDocuments({ 'plan.plan': plan._id, 'plan.endsAt': { $gt: new Date() } });
  if (users) throw badRequest(`${users} ${users === 1 ? 'user is' : 'users are'} on this plan. Turn it off instead, so nobody new can take it.`);
  await plan.deleteOne();
  await audit(req, 'Deleted plan', plan.name, planSummary(plan));
  res.status(204).end();
});

// ---- Coupons -----------------------------------------------------------------------------------

const more = (max) => z.number().int('Enter a whole number.').min(1, 'Enter 1 or more.').max(max).nullable().default(null);
const couponSchema = z
  .object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,30}$/, 'Use 3 to 30 letters, numbers, - or _, without spaces.'),
    type: z.enum(['percent', 'amount']),
    value: rupees.refine((value) => value > 0, 'Enter more than 0.'),
    maxDiscount: rupees.refine((value) => value > 0, 'Enter more than 0.').nullable().default(null),
    minAmount: rupees.nullable().default(null),
    plans: z.array(objectId).max(100).default([]),
    months: z.array(z.number().refine((months) => PLAN_MONTHS.includes(months))).max(4).default([]),
    endsOn: endDate.nullable().default(null),
    maxUses: more(1_000_000),
    perUser: more(1000),
    active: z.boolean().default(true),
  })
  .refine(({ type, value }) => type !== 'percent' || value <= 100, { path: ['value'], message: 'A percentage cannot be over 100.' })
  .transform((coupon) => ({ ...coupon, maxDiscount: coupon.type === 'percent' ? coupon.maxDiscount : null }));
const publicCoupon = ({ _id, code, type, value, maxDiscount, minAmount, plans, months, endsOn, maxUses, perUser, active, used }) => ({
  id: _id, code, type, value, maxDiscount, minAmount, plans, months, endsOn, maxUses, perUser, active, used, expired: Boolean(endsOn && endsOn < todayIn()),
});
const couponSummary = ({ active, type, value }) => `${active ? 'Active' : 'Off'}. ${type === 'percent' ? `${value}% off` : `₹${value} off`}`;
const saveCoupon = async (save) => {
  try {
    const coupon = await save();
    if (!coupon) throw notFound('Coupon');
    return coupon;
  } catch (error) {
    if (error.code === 11000) throw Object.assign(new ApiError(409, 'This code already exists.'), { field: 'code' });
    throw error;
  }
};

adminRoutes.get('/coupons', allow('plans.manage'), async (req, res) => {
  const coupons = await Coupon.find().sort({ createdAt: -1 }).limit(500).lean();
  res.json({ coupons: coupons.map(publicCoupon) });
});

adminRoutes.post('/coupons', allow('plans.manage'), async (req, res) => {
  const body = parse(couponSchema, req.body);
  const coupon = await saveCoupon(() => Coupon.create(body));
  await audit(req, 'Created coupon', coupon.code, couponSummary(coupon));
  res.status(201).json({ coupon: publicCoupon(coupon) });
});

adminRoutes.put('/coupons/:id', allow('plans.manage'), async (req, res) => {
  const body = parse(couponSchema, req.body);
  const id = parse(objectId, req.params.id);
  const coupon = await saveCoupon(() => Coupon.findByIdAndUpdate(id, { $set: body }, { returnDocument: 'after', runValidators: true }));
  await audit(req, 'Changed coupon', coupon.code, couponSummary(coupon));
  res.json({ coupon: publicCoupon(coupon) });
});

adminRoutes.delete('/coupons/:id', allow('plans.manage'), async (req, res) => {
  const coupon = await Coupon.findByIdAndDelete(parse(objectId, req.params.id));
  if (!coupon) throw notFound('Coupon');
  await audit(req, 'Deleted coupon', coupon.code, couponSummary(coupon));
  res.status(204).end();
});

// ---- Team --------------------------------------------------------------------------------------

const role = z.enum(Object.keys(ROLES)).default('admin');

adminRoutes.get('/team', allow('team.manage'), async (req, res) => {
  const admins = await Admin.find().sort({ createdAt: 1 }).lean();
  res.json({
    team: admins.map(publicAdmin),
    roles: Object.entries(ROLES).map(([id, { label, description }]) => ({ id, label, description })),
  });
});

adminRoutes.post('/team', allow('team.manage'), async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80), email, role }), req.body);
  if (await Admin.exists({ email: body.email })) throw new ApiError(409, 'This person is already on the team.');
  const temporaryPassword = createTemporaryPassword();
  const admin = await Admin.create({ ...body, role: 'admin', mustChangePassword: true, passwordHash: await hashPassword(temporaryPassword) });
  await audit(req, 'Added admin', admin.email);
  res.status(201).json({ member: publicAdmin(admin), temporaryPassword });
});

/** Admins cannot change their own access, which also guarantees one admin always remains. */
const findTeammate = async (req) => {
  const admin = await Admin.findById(parse(objectId, req.params.id));
  if (!admin) throw notFound('Team member');
  if (admin._id.equals(req.admin._id)) throw badRequest('You cannot change your own access.');
  return admin;
};

adminRoutes.patch('/team/:id', allow('team.manage'), async (req, res) => {
  const body = parse(z.object({ status: z.enum(['active', 'suspended']).optional() }), req.body);
  const admin = await findTeammate(req);
  admin.set(body);
  admin.tokenVersion += 1;
  await admin.save();
  await audit(req, 'Changed admin access', admin.email, admin.status);
  res.json({ member: publicAdmin(admin) });
});

adminRoutes.post('/team/:id/reset-password', allow('team.manage'), async (req, res) => {
  const admin = await findTeammate(req);
  const temporaryPassword = createTemporaryPassword();
  admin.set({ passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true, tokenVersion: admin.tokenVersion + 1 });
  await admin.save();
  await audit(req, 'Reset team member password', admin.email);
  res.json({ temporaryPassword });
});

adminRoutes.delete('/team/:id', allow('team.manage'), async (req, res) => {
  const admin = await findTeammate(req);
  await admin.deleteOne();
  await audit(req, 'Removed team member', admin.email);
  res.status(204).end();
});

// ---- Audit log ---------------------------------------------------------------------------------

adminRoutes.get('/audit', allow('audit.read'), async (req, res) => {
  const { page } = parse(pageQuery, req.query);
  const [total, entries] = await Promise.all([
    AuditLog.countDocuments(),
    AuditLog.find().sort({ createdAt: -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
  ]);
  res.json({ total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), entries: entries.map(({ _id, ...rest }) => ({ id: _id, ...rest })) });
});
