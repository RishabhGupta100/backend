import { randomUUID } from 'node:crypto';
import cron from 'node-cron';
import { config } from '../config.js';
import { Medicine, Notification, User } from '../models/index.js';
import { addDays, daysBetween, todayIn } from '../lib/dates.js';
import { emailIsReady, sendDigest } from './email.js';

const MAX_EMAIL_ATTEMPTS = 3;
const EMAIL_WINDOW = 3 * 86_400_000;

/** The notification due for a medicine today, or null. */
export function dueStage(medicine, daysBefore, today) {
  if (medicine.status !== 'active') return null;
  const daysLeft = daysBetween(today, medicine.expiryDate);
  const base = `${medicine._id}:${medicine.expiryDate}`;
  if (daysLeft < 0) return { key: `${base}:expired`, kind: 'expired', daysLeft };
  if (medicine.snoozedUntil) {
    return medicine.snoozedUntil > today ? null : { key: `${base}:snooze:${medicine.snoozedUntil}`, kind: 'expiring', daysLeft };
  }
  const thresholds = medicine.reminderDays ? [medicine.reminderDays] : daysBefore;
  // The closest threshold already passed, so a day missed by the job is caught up on the next one.
  const stage = thresholds.filter((days) => daysLeft <= days).sort((a, b) => a - b)[0];
  return stage === undefined ? null : { key: `${base}:${stage}`, kind: 'expiring', daysLeft };
}

/** Creates any in-app notification that is due. Safe to call as often as you like. */
export async function createDueNotifications(user, medicines, today = todayIn(user.timezone)) {
  const writes = medicines.flatMap((medicine) => {
    const due = dueStage(medicine, user.reminders.daysBefore, today);
    if (!due) return [];
    const now = new Date();
    return {
      updateOne: {
        filter: { key: due.key },
        update: {
          $setOnInsert: {
            ...due,
            user: user._id,
            medicine: medicine._id,
            medicineName: medicine.name,
            expiryDate: medicine.expiryDate,
            readAt: null,
            email: { status: user.reminders.email ? 'pending' : 'skipped', attempts: 0 },
            createdAt: now,
            updatedAt: now,
          },
        },
        upsert: true,
        timestamps: false,
      },
    };
  });
  if (!writes.length) return 0;
  const result = await Notification.bulkWrite(writes, { ordered: false });
  return result.upsertedCount;
}

async function emailPending(user, today) {
  // Claim first, so two runs at the same moment never send the same reminder twice.
  const batch = randomUUID();
  const claimed = await Notification.updateMany(
    { user: user._id, 'email.status': 'pending', createdAt: { $gte: new Date(Date.now() - EMAIL_WINDOW) } },
    { $set: { 'email.status': 'sending', 'email.batch': batch, 'email.claimedAt': new Date() }, $inc: { 'email.attempts': 1 } },
  );
  if (!claimed.modifiedCount) return false;

  const notifications = await Notification.find({ 'email.batch': batch }).populate('medicine').lean();
  const medicines = new Map();
  for (const { medicine } of notifications) {
    if (medicine?.status === 'active') medicines.set(String(medicine._id), medicine);
  }
  const items = [...medicines.values()]
    .map((medicine) => ({ ...medicine, daysLeft: daysBetween(today, medicine.expiryDate) }))
    .sort((a, b) => a.daysLeft - b.daysLeft);
  if (!items.length) {
    await Notification.updateMany({ 'email.batch': batch }, { $set: { 'email.status': 'skipped' } });
    return false;
  }
  try {
    const sent = await sendDigest(user, items);
    await Notification.updateMany({ 'email.batch': batch }, { $set: { 'email.status': sent ? 'sent' : 'pending' } });
    return sent;
  } catch (error) {
    console.error('Reminder email failed:', error.message);
    const batchFilter = { 'email.batch': batch };
    await Notification.updateMany({ ...batchFilter, 'email.attempts': { $lt: MAX_EMAIL_ATTEMPTS } }, { $set: { 'email.status': 'pending' } });
    await Notification.updateMany({ ...batchFilter, 'email.status': 'sending' }, { $set: { 'email.status': 'failed' } });
    return false;
  }
}

export async function runReminders() {
  const summary = { users: 0, notifications: 0, emails: 0 };
  // Anything left in "sending" for an hour belongs to a run that crashed.
  await Notification.updateMany(
    { 'email.status': 'sending', 'email.claimedAt': { $lt: new Date(Date.now() - 3_600_000) } },
    { $set: { 'email.status': 'pending' } },
  );
  const canEmail = await emailIsReady();
  for await (const user of User.find({ status: 'active' }).cursor()) {
    try {
      const today = todayIn(user.timezone);
      const medicines = await Medicine.find({
        user: user._id,
        status: 'active',
        expiryDate: { $lte: addDays(today, 366) },
      }).lean();
      summary.users += 1;
      summary.notifications += await createDueNotifications(user, medicines, today);
      if (canEmail && user.emailVerified && user.reminders.email && (await emailPending(user, today))) summary.emails += 1;
    } catch (error) {
      console.error('Reminders failed for one user:', error.message);
    }
  }
  return summary;
}

export function scheduleReminders() {
  const { reminderHour: hour, reminderTimezone: timezone } = config;
  const run = () =>
    runReminders()
      .then((summary) => console.log('Reminder run finished', summary))
      .catch((error) => console.error('Reminder run failed', error));
  cron.schedule(`0 ${hour} * * *`, run, { timezone });
  // If the server was down at the scheduled hour, catch up now. Repeat runs send nothing twice.
  const hourNow = Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  if (hourNow >= hour) run();
}
