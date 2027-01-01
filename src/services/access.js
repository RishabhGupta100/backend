import { ApiError } from '../lib/errors.js';
import { Allowance, MAX_SHELF, Medicine, Plan } from '../models/index.js';
import { isCurrent } from './billing.js';

const pick = (source, shelfLimit) => ({
  shelfLimit: source?.shelfLimit ?? shelfLimit,
  reminderEmails: source?.reminderEmails ?? 1,
  whatsapp: source?.whatsapp ?? false,
});

/** What everyone gets without a plan. The admin sets it. */
export const freeAccess = async () => pick(await Allowance.findById('free').lean(), 50);
export const planAccess = (plan) => pick(plan, MAX_SHELF);

/** What this user may do now. A plan never gives less than having none. */
export async function accessOf(user) {
  const [free, plan] = await Promise.all([freeAccess(), isCurrent(user.plan) ? Plan.findById(user.plan.plan).lean() : null]);
  if (!plan) return free;
  const paid = planAccess(plan);
  return {
    shelfLimit: Math.max(free.shelfLimit, paid.shelfLimit),
    reminderEmails: Math.max(free.reminderEmails, paid.reminderEmails),
    whatsapp: free.whatsapp || paid.whatsapp,
  };
}

/** Finished medicines take no room. */
export const shelfCount = (user) => Medicine.countDocuments({ user: user._id, status: 'active' });

export async function assertRoom(user) {
  const [{ shelfLimit }, used] = await Promise.all([accessOf(user), shelfCount(user)]);
  if (used >= shelfLimit) {
    throw new ApiError(403, `Your shelf is full: it holds ${shelfLimit} medicine${shelfLimit === 1 ? '' : 's'}. Finish or delete one, or choose a bigger plan.`, 'shelf_full', { used, limit: shelfLimit });
  }
}

const lines = new Map();
/** Runs work that takes a place on the shelf, one at a time for each user, so adding several at once cannot pass the limit. */
export async function withRoom(user, work) {
  const key = String(user._id);
  const turn = (lines.get(key) ?? Promise.resolve()).then(async () => {
    await assertRoom(user);
    return work();
  });
  const settled = turn.catch(() => {});
  lines.set(key, settled);
  settled.then(() => lines.get(key) === settled && lines.delete(key));
  return turn;
}
