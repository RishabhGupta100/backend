import { randomUUID } from 'node:crypto';
import cron from 'node-cron';
import { config } from '../config.js';
import { Medicine, Notification, User } from '../models/index.js';
import { addDays, daysBetween, todayIn } from '../lib/dates.js';
import { accessOf } from './access.js';
import { emailIsReady, sendDigest } from './email.js';
import { loadWhatsApp, sendWhatsAppDigest } from './whatsapp.js';

const MAX_ATTEMPTS = 3;
const SEND_WINDOW = 3 * 86_400_000;

/** The ways a stored reminder reaches people outside the app. Each keeps its own state in the notification, under its name. */
const CHANNELS = {
  email: {
    ready: emailIsReady,
    wantedBy: { emailVerified: true, 'reminders.email': true },
    async send(user, items) {
      const { reminderEmails } = await accessOf(user);
      // After a plan ends, the extra addresses are kept but get nothing.
      return sendDigest(user, items, (user.extraEmails ?? []).slice(0, reminderEmails - 1));
    },
  },
  whatsapp: {
    ready: async () => Boolean(await loadWhatsApp()),
    wantedBy: { 'whatsapp.on': true },
    allowed: async (user) => (await accessOf(user)).whatsapp,
    send: sendWhatsAppDigest,
  },
};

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
            whatsapp: { status: user.whatsapp?.on ? 'pending' : 'skipped', attempts: 0 },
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

async function sendWaiting(channel, user, today) {
  const field = (name) => `${channel}.${name}`;
  // Claim first, so two runs at the same moment never send the same reminder twice.
  const batch = randomUUID();
  const claimed = await Notification.updateMany(
    { user: user._id, [field('status')]: 'pending', createdAt: { $gte: new Date(Date.now() - SEND_WINDOW) } },
    { $set: { [field('status')]: 'sending', [field('batch')]: batch, [field('claimedAt')]: new Date() }, $inc: { [field('attempts')]: 1 } },
  );
  if (!claimed.modifiedCount) return false;

  const notifications = await Notification.find({ [field('batch')]: batch }).populate('medicine').lean();
  const medicines = new Map();
  for (const { medicine } of notifications) {
    // It may have been finished or snoozed after midnight.
    if (medicine?.status === 'active' && !(medicine.snoozedUntil > today)) medicines.set(String(medicine._id), medicine);
  }
  const items = [...medicines.values()]
    .map((medicine) => ({ ...medicine, daysLeft: daysBetween(today, medicine.expiryDate) }))
    .sort((a, b) => a.daysLeft - b.daysLeft);
  if (!items.length) {
    await Notification.updateMany({ [field('batch')]: batch }, { $set: { [field('status')]: 'skipped' } });
    return false;
  }
  try {
    const sent = await CHANNELS[channel].send(user, items);
    await Notification.updateMany({ [field('batch')]: batch }, { $set: { [field('status')]: sent ? 'sent' : 'pending' } });
    return sent;
  } catch (error) {
    console.error(`Reminder by ${channel} failed:`, error.message);
    const batchFilter = { [field('batch')]: batch };
    await Notification.updateMany({ ...batchFilter, [field('attempts')]: { $lt: MAX_ATTEMPTS } }, { $set: { [field('status')]: 'pending' } });
    await Notification.updateMany({ ...batchFilter, [field('status')]: 'sending' }, { $set: { [field('status')]: 'failed' } });
    return false;
  }
}

/** The midnight job: finds what is due today and stores it, with its email waiting. Sends nothing. */
export async function prepareReminders() {
  const summary = { users: 0, notifications: 0 };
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
    } catch (error) {
      console.error(`Finding reminders failed for user ${user._id}:`, error.message);
    }
  }
  return summary;
}

async function sendChannel(channel) {
  const { ready, wantedBy, allowed } = CHANNELS[channel];
  // Anything left in "sending" for an hour belongs to a run that crashed.
  await Notification.updateMany(
    { [`${channel}.status`]: 'sending', [`${channel}.claimedAt`]: { $lt: new Date(Date.now() - 3_600_000) } },
    { $set: { [`${channel}.status`]: 'pending' } },
  );
  if (!(await ready())) return 0;
  let sent = 0;
  const waiting = await Notification.distinct('user', { [`${channel}.status`]: 'pending', createdAt: { $gte: new Date(Date.now() - SEND_WINDOW) } });
  for await (const user of User.find({ _id: { $in: waiting }, status: 'active', ...wantedBy }).cursor()) {
    try {
      if (allowed && !(await allowed(user))) continue;
      if (await sendWaiting(channel, user, todayIn(user.timezone))) sent += 1;
    } catch (error) {
      console.error(`Sending reminders by ${channel} failed for user ${user._id}:`, error.message);
    }
  }
  return sent;
}

/** The morning job: sends what is stored and waiting, one message per person on each channel. */
export async function sendReminders() {
  const [emails, whatsapp] = await Promise.all([sendChannel('email'), sendChannel('whatsapp')]);
  return { emails, whatsapp };
}

/** Looks again before sending, so a midnight the server missed is not lost. Nothing is stored or sent twice. */
export async function runReminders() {
  const found = await prepareReminders();
  return { ...found, ...(await sendReminders()) };
}

/** Starts the daily jobs. Resolves with them once today's reminders are stored. */
export async function scheduleReminders() {
  const { reminderHour: hour, reminderTimezone: timezone } = config;
  const logged = (name, job) => () =>
    job().then((summary) => console.log(`${name} finished`, summary), (error) => console.error(`${name} failed:`, error));
  const lookUp = logged('Reminder lookup', prepareReminders);
  const jobs = [
    cron.schedule('0 0 * * *', lookUp, { timezone }),
    cron.schedule(`0 ${hour} * * *`, logged('Reminder sending', runReminders), { timezone }),
  ];
  // The server may have been off at midnight. This only stores: a start or restart must never send reminder emails.
  await lookUp();
  return jobs;
}
