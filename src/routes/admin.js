import { Router } from 'express';
import { z } from 'zod';
import { checkPassword, endSession, hashPassword, startSession } from '../lib/auth.js';
import { createTemporaryPassword } from '../lib/crypto.js';
import { addDays, todayIn } from '../lib/dates.js';
import { ApiError, badRequest, notFound } from '../lib/errors.js';
import { ROLES } from '../lib/roles.js';
import { allow, audit, limit, objectId, parse, requireAdmin } from '../middleware/index.js';
import { Admin, AuditLog, Medicine, Notification, Scan, User } from '../models/index.js';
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
  await audit(req, 'Ran reminders by hand', '', `${summary.notifications} notifications, ${summary.emails} emails`);
  res.json({ summary });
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
