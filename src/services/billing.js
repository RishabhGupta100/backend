import cron from 'node-cron';
import { DEFAULT_TIMEZONE, addMonths, endOfDay, todayIn } from '../lib/dates.js';
import { ApiError, badRequest, notFound } from '../lib/errors.js';
import { Coupon, Payment, Plan, User } from '../models/index.js';
import { loadIntegration } from './integrations.js';
import { razorpay } from './razorpay.js';

const LINK_MINUTES = 30; // Razorpay needs at least 15.
const LOCK_MS = 90_000;
const paise = (rupees) => Math.round(rupees * 100);

export const isCurrent = (plan) => Boolean(plan && plan.endsAt > new Date());
export const publicUserPlan = (plan) => (plan ? { id: plan.plan, name: plan.name, startsAt: plan.startsAt, endsAt: plan.endsAt, current: isCurrent(plan) } : null);
export const planEnd = (from, months) => endOfDay(addMonths(todayIn(DEFAULT_TIMEZONE, from), months));

// ---- Price -------------------------------------------------------------------------------------

const couponError = (message) => Object.assign(badRequest(message, 'coupon'), { field: 'coupon' });
const inRupees = (amount) => `₹${amount.toLocaleString('en-IN')}`;

async function findCoupon(user, code, { plan, months, base }) {
  const coupon = await Coupon.findOne({ code: code.toUpperCase() }).lean();
  if (!coupon?.active) throw couponError('This coupon code is not valid.');
  if (coupon.endsOn && coupon.endsOn < todayIn()) throw couponError('This coupon has expired.');
  if (coupon.plans.length && !coupon.plans.some((id) => id.equals(plan._id))) throw couponError('This coupon does not work for this plan.');
  if (coupon.months.length && !coupon.months.includes(months)) throw couponError(`This coupon works only for ${coupon.months.join(', ')} month plans.`);
  if (coupon.minAmount && base < paise(coupon.minAmount)) throw couponError(`This coupon needs an order of ${inRupees(coupon.minAmount)} or more.`);
  const [paid, held] = await Promise.all([
    Payment.countDocuments({ user: user._id, coupon: coupon._id, status: 'paid' }),
    Payment.countDocuments({ user: user._id, coupon: coupon._id, status: 'pending', couponHeld: true }),
  ]);
  if (coupon.perUser && paid >= coupon.perUser) throw couponError('You have already used this coupon.');
  // The user's own unfinished order is replaced by the next one, so it does not count against them.
  if (coupon.maxUses && coupon.used - held >= coupon.maxUses) throw couponError('This coupon has been used up.');
  return coupon;
}

/** What a plan costs this user. All amounts are in paise. */
export async function quote(user, { plan: planId, months, coupon: code = '' }) {
  const plan = await Plan.findOne({ _id: planId, active: true }).lean();
  const entry = plan?.prices.find((price) => price.months === months);
  if (!entry) throw new ApiError(404, 'This plan is no longer offered. Choose another one.', 'plan_gone');
  const base = paise(entry.price);
  if (!code) return { plan, months, base, amount: base, coupon: null };
  if (!base) throw couponError('This plan is free, so it needs no coupon.');
  const coupon = await findCoupon(user, code, { plan, months, base });
  let discount = coupon.type === 'percent' ? Math.round((base * coupon.value) / 100) : paise(coupon.value);
  if (coupon.maxDiscount) discount = Math.min(discount, paise(coupon.maxDiscount));
  let amount = Math.max(0, base - discount);
  if (amount > 0 && amount < 100) amount = 100; // Razorpay takes ₹1 or more.
  return { plan, months, base, amount, coupon };
}

// ---- Turning payments into plans ---------------------------------------------------------------

/** Gives the plan time for a paid order, once. The same plan is extended; another plan starts now. */
async function grant(payment) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const user = await User.findById(payment.user).select('+paidFor');
    if (user && !user.paidFor?.some((id) => id.equals(payment._id))) {
      const extend = isCurrent(user.plan) && user.plan.plan.equals(payment.plan);
      const plan = {
        plan: payment.plan,
        name: payment.planName,
        startsAt: extend ? user.plan.startsAt : new Date(),
        endsAt: planEnd(extend ? user.plan.endsAt : new Date(), payment.months),
        source: payment.amount ? 'payment' : 'free',
      };
      // Only if the plan is still the one just read: an admin or another payment may have changed it.
      const given = await User.updateOne(
        { _id: user._id, paidFor: { $ne: payment._id }, 'plan.endsAt': user.plan?.endsAt ?? null, 'plan.plan': user.plan?.plan ?? null },
        { $set: { plan }, $push: { paidFor: payment._id } },
      );
      if (!given.modifiedCount) continue;
    }
    await Payment.updateOne({ _id: payment._id }, { $set: { granted: true } });
    return;
  }
  throw new Error(`Could not give the plan for payment ${payment._id}. It is tried again in a few minutes.`);
}

/** Ends an unpaid order and gives its coupon use back. */
async function close(payment, status) {
  const closed = await Payment.findOneAndUpdate({ _id: payment._id, status: 'pending' }, { $set: { status } });
  if (closed?.couponHeld) await Coupon.updateOne({ _id: closed.coupon, used: { $gt: 0 } }, { $inc: { used: -1 } });
}

/** Asks Razorpay what happened to an order. Only Razorpay's own answer counts, never what the browser says. */
async function settle(payment, keys) {
  if (!payment.linkId) {
    // The server stopped before the payment page was made.
    if (Date.now() - payment.createdAt > 5 * 60_000) await close(payment, 'failed');
    return;
  }
  const link = await razorpay(keys, `/payment_links/${payment.linkId}`);
  if (link.status === 'paid') {
    if (link.amount !== payment.amount || link.amount_paid < payment.amount || link.currency !== 'INR') throw new Error(`Payment ${payment._id} does not match its Razorpay link ${payment.linkId}.`);
    const paid = await Payment.findOneAndUpdate(
      { _id: payment._id, status: 'pending' },
      { $set: { status: 'paid', paidAt: new Date(), razorpayPaymentId: link.payments?.find(({ status }) => status === 'captured')?.payment_id ?? link.payments?.[0]?.payment_id ?? '' } },
      { returnDocument: 'after' },
    );
    if (paid) await grant(paid);
  } else if (link.status === 'expired' || link.status === 'cancelled') await close(payment, link.status);
}

const OPEN = { $or: [{ status: 'pending' }, { status: 'paid', granted: false }] };

/** Brings unfinished orders up to date: one user's when they come back from paying, everyone's every few minutes. */
export async function settleOrders(userId) {
  const orders = await Payment.find({ ...OPEN, ...(userId && { user: userId }) });
  if (!orders.length) return;
  const keys = await loadIntegration('razorpay', { evenIfOff: true });
  for (const order of orders) {
    try {
      if (order.status === 'paid') await grant(order);
      else if (keys || !order.linkId) await settle(order, keys);
    } catch (error) {
      console.error(`Checking payment ${order._id} failed:`, error.message);
    }
  }
}

// People also close the tab right after paying. This finds their payment.
export const scheduleBilling = () => cron.schedule('*/3 * * * *', () => settleOrders().catch((error) => console.error('Checking payments failed:', error.message)));

// ---- Checkout ----------------------------------------------------------------------------------

const unavailable = () => new ApiError(502, 'The payment page could not be opened. Nothing was charged. Try again.', 'payment_failed');

/** Cancels the user's unfinished orders, so an old payment page in another tab cannot be paid too. */
async function dropOldOrders(user, keys) {
  for (const order of await Payment.find({ user: user._id, status: 'pending' })) {
    try {
      if (order.linkId) {
        if (!keys) throw new Error('Razorpay is not set up.');
        // Refused when it was paid or has expired meanwhile. What really happened is read next.
        await razorpay(keys, `/payment_links/${order.linkId}/cancel`, {}).catch(() => {});
        await settle(order, keys);
      } else await close(order, 'failed');
    } catch (error) {
      console.error(`Closing order ${order._id} failed:`, error.message);
      throw unavailable();
    }
    const { status } = await Payment.findById(order._id).lean();
    if (status === 'paid') throw new ApiError(409, 'Your earlier payment has just gone through, so nothing more was charged.', 'already_paid');
    if (status === 'pending') throw unavailable();
  }
}

async function makeOrder(user, wanted, siteUrl) {
  const keys = await loadIntegration('razorpay');
  await dropOldOrders(user, keys ?? (await loadIntegration('razorpay', { evenIfOff: true })));
  const { plan, months, base, amount, coupon } = await quote(user, wanted);
  if (amount !== wanted.amount) throw new ApiError(409, 'The price has changed. Check the new total and try again.', 'price_changed');
  if (!amount && isCurrent(user.plan) && user.plan.plan.equals(plan._id)) throw badRequest('You already have this plan.');
  if (amount && !keys) throw new ApiError(503, 'Online payment is not available right now.', 'payments_off');

  const order = await Payment.create({ user: user._id, plan: plan._id, planName: plan.name, months, listAmount: base, amount, coupon: coupon?._id, couponCode: coupon?.code });
  try {
    if (coupon) {
      // Checked and counted in one step, so the last use cannot go to two people.
      const taken = await Coupon.updateOne({ _id: coupon._id, active: true, ...(coupon.maxUses && { used: { $lt: coupon.maxUses } }) }, { $inc: { used: 1 } });
      if (!taken.modifiedCount) throw couponError('This coupon has been used up.');
      await Payment.updateOne({ _id: order._id }, { $set: { couponHeld: true } });
    }
    if (!amount) {
      await Payment.updateOne({ _id: order._id }, { $set: { status: 'paid', paidAt: new Date() } });
      await grant(order);
      return { done: true };
    }
    const link = await razorpay(keys, '/payment_links', {
      amount,
      currency: 'INR',
      accept_partial: false,
      expire_by: Math.floor(Date.now() / 1000) + LINK_MINUTES * 60,
      reference_id: String(order._id),
      description: `${plan.name}, ${months} month${months === 1 ? '' : 's'}`,
      customer: { name: user.name, email: user.email },
      notify: { sms: false, email: false },
      reminder_enable: false,
      callback_url: `${siteUrl}/plans?payment=done`,
      callback_method: 'get',
    });
    await Payment.updateOne({ _id: order._id }, { $set: { linkId: link.id } });
    return { url: link.short_url };
  } catch (error) {
    await close(order, 'failed');
    if (error instanceof ApiError) throw error;
    console.error('Making a payment page failed:', error.message);
    throw unavailable();
  }
}

export async function checkout(user, wanted, siteUrl) {
  const now = new Date();
  const locked = await User.updateOne(
    { _id: user._id, $or: [{ checkoutLock: null }, { checkoutLock: { $lt: new Date(now - LOCK_MS) } }] },
    { $set: { checkoutLock: now } },
    { timestamps: false },
  );
  if (!locked.modifiedCount) throw new ApiError(409, 'Your payment page is already being prepared. Wait a moment.', 'busy');
  try {
    return await makeOrder(user, wanted, siteUrl);
  } finally {
    await User.updateOne({ _id: user._id, checkoutLock: now }, { $unset: { checkoutLock: 1 } }, { timestamps: false });
  }
}

/** An admin gives a user a plan, or takes it away. */
export async function setUserPlan(user, { plan: planId, months, endsOn }) {
  if (!planId) return User.findByIdAndUpdate(user._id, { $unset: { plan: 1 } }, { returnDocument: 'after' });
  const plan = await Plan.findById(planId).lean();
  if (!plan) throw notFound('Plan');
  const now = new Date();
  const endsAt = endsOn ? endOfDay(endsOn) : planEnd(now, months);
  if (endsAt <= now) throw Object.assign(badRequest('Choose a date that has not passed.'), { field: 'endsOn' });
  return User.findByIdAndUpdate(user._id, { $set: { plan: { plan: plan._id, name: plan.name, startsAt: now, endsAt, source: 'admin' } } }, { returnDocument: 'after', runValidators: true });
}

export const publicPayment = ({ _id, planName, months, amount, listAmount, couponCode, status, razorpayPaymentId, paidAt, createdAt }) => ({
  id: _id, planName, months, amount: amount / 100, listAmount: listAmount / 100, couponCode, status, razorpayPaymentId, at: paidAt ?? createdAt,
});
