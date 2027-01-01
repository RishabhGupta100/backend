import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dates, models, providers, start } from './helpers.js';
import { saveIntegration } from '../src/services/integrations.js';
import { settleOrders } from '../src/services/billing.js';

let site;
let admin;
let gold;
let basic;
const { links } = providers;
const keys = (enabled = true) => saveIntegration('razorpay', { enabled, secret: 'rzp-secret-1234', settings: { keyId: 'rzp_test_abcdef123' } });
const day = (value) => dates.todayIn('Asia/Kolkata', new Date(value));
const today = () => dates.todayIn();
const pay = (link = [...links.values()].at(-1)) => Object.assign(link, { status: 'paid', amount_paid: link.amount, payments: [{ payment_id: 'pay_1', status: 'captured' }] });
const coupon = (change) => admin('POST', '/admin/coupons', { type: 'percent', value: 10, perUser: 1, ...change }).then((res) => res.body.coupon);
const used = async (code) => (await models.Coupon.findOne({ code })).used;

before(async () => {
  site = await start();
  admin = await site.signInAdmin('admin');
  await keys();
  const plan = (body) => admin('POST', '/admin/plans', { active: true, ...body }).then((res) => res.body.plan);
  gold = await plan({ name: 'Gold', prices: [{ months: 1, price: 499 }, { months: 12, price: 4999.5 }] });
  basic = await plan({ name: 'Basic', position: 2, prices: [{ months: 1, price: 0 }, { months: 3, price: 300 }] });
});
after(() => site.stop());

test('months are added by the calendar', () => {
  assert.equal(dates.addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(dates.addMonths('2027-11-30', 3), '2028-02-29');
  assert.equal(dates.addMonths('2027-01-15', 12), '2028-01-15');
});

test('pay, come back, extend, and never count a payment twice', async () => {
  const { call, user } = await site.signUp('pay@example.com');
  assert.equal(user.plan, null);
  assert.equal((await site.client()('GET', '/plans')).status, 401);
  assert.deepEqual((await call('GET', '/plans')).body.plans.map(({ name }) => name), ['Gold', 'Basic']);
  const buy = { plan: gold.id, months: 12, amount: 4999.5 };
  assert.equal((await call('POST', '/plans/checkout', { ...buy, amount: 1 })).body.code, 'price_changed', 'the browser cannot set the price');
  assert.equal((await call('POST', '/plans/checkout', { ...buy, months: 6 })).status, 404);

  const first = await call('POST', '/plans/checkout', buy, { origin: 'http://localhost:5173' });
  const link = [...links.values()].at(-1);
  assert.equal(first.body.url, link.short_url);
  assert.deepEqual([link.amount, link.currency, link.callback_url], [499950, 'INR', 'http://localhost:5173/plans?payment=done']);
  const unpaid = (await call('POST', '/plans/confirm')).body;
  assert.deepEqual([unpaid.status, unpaid.user.plan], ['pending', null], 'coming back without paying gives nothing');

  pay(link);
  await Promise.all([call('POST', '/plans/confirm'), call('POST', '/plans/confirm'), settleOrders()]);
  const paid = (await call('POST', '/plans/confirm')).body;
  assert.deepEqual([paid.status, paid.user.plan.name, paid.user.plan.current, day(paid.user.plan.endsAt)], ['paid', 'Gold', true, dates.addMonths(today(), 12)]);
  assert.equal((await call('GET', '/plans')).body.payments[0].amount, 4999.5);

  // The same plan again adds to the end. The tab was closed this time, so the job finds it.
  await call('POST', '/plans/checkout', { plan: gold.id, months: 1, amount: 499 });
  pay();
  await settleOrders();
  assert.equal(day((await call('GET', '/auth/me')).body.user.plan.endsAt), dates.addMonths(dates.addMonths(today(), 12), 1));
  // Another plan starts today.
  await call('POST', '/plans/checkout', { plan: basic.id, months: 3, amount: 300 });
  pay();
  const { user: moved } = (await call('POST', '/plans/confirm')).body;
  assert.deepEqual([moved.plan.name, day(moved.plan.endsAt)], ['Basic', dates.addMonths(today(), 3)]);
});

test('a second checkout closes the first, unless it was paid', async () => {
  const { call } = await site.signUp('twice@example.com');
  const buy = { plan: gold.id, months: 1, amount: 499 };
  const before = links.size;
  const both = await Promise.all([call('POST', '/plans/checkout', buy), call('POST', '/plans/checkout', buy)]);
  const open = [...links.values()].slice(before).filter(({ status }) => status === 'created');
  assert.equal(open.length, 1, 'two taps leave one page that can be paid');
  assert.ok(both.some(({ status }) => status === 200));
  pay(open[0]);
  assert.equal((await call('POST', '/plans/checkout', buy)).body.code, 'already_paid');
  assert.equal((await call('GET', '/auth/me')).body.user.plan.name, 'Gold');

  providers.next.razorpayFails = true;
  assert.equal((await call('POST', '/plans/checkout', buy)).status, 502);
  providers.next.razorpayFails = false;
  await keys(false);
  assert.equal((await call('GET', '/plans')).body.canPay, false);
  assert.equal((await call('POST', '/plans/checkout', buy)).body.code, 'payments_off');
  await keys();
  const wrong = await call('POST', '/plans/checkout', { ...buy, months: 12, amount: 4999.5 });
  assert.equal(wrong.status, 200);
  Object.assign(pay(), { amount: 100, amount_paid: 100 });
  assert.equal((await call('POST', '/plans/confirm')).body.status, 'pending', 'a different amount is not accepted');
});

test('coupons', async () => {
  const one = await site.signUp('c1@example.com');
  const two = await site.signUp('c2@example.com');
  const ask = (person, code, change = {}) => person.call('POST', '/plans/quote', { plan: gold.id, months: 1, coupon: code, ...change });
  const buy = (person, code, amount, change = {}) => person.call('POST', '/plans/checkout', { plan: gold.id, months: 1, coupon: code, amount, ...change });

  await coupon({ code: 'save50', value: 50, maxDiscount: 100 });
  await coupon({ code: 'FLAT99', type: 'amount', value: 99, minAmount: 1000 });
  await coupon({ code: 'YEAR', months: [12] });
  await coupon({ code: 'BASIC', plans: [basic.id] });
  await coupon({ code: 'OLD', endsOn: dates.addDays(today(), -1) });
  await coupon({ code: 'TODAY', endsOn: today() });
  await coupon({ code: 'OFF', active: false });
  await coupon({ code: 'ALMOST', type: 'amount', value: 498.5 });
  assert.deepEqual((await ask(one, ' Save50 ')).body, { base: 499, amount: 399, coupon: 'SAVE50' });
  assert.equal((await ask(one, 'TODAY')).body.amount, 449.1);
  assert.equal((await ask(one, 'ALMOST')).body.amount, 1, 'Razorpay takes at least a rupee');
  assert.equal((await ask(one, 'FLAT99', { months: 12 })).body.amount, 4900.5);
  for (const [code, message] of [['NOPE', /not valid/], ['OFF', /not valid/], ['OLD', /expired/], ['YEAR', /only for 12 month/], ['BASIC', /this plan/], ['FLAT99', /1,000 or more/]]) {
    const res = await ask(one, code);
    assert.deepEqual([res.status, res.body.field], [400, 'coupon'], code);
    assert.match(res.body.error, message);
  }
  assert.match((await ask(one, 'BASIC', { plan: basic.id })).body.error, /is free/);

  // One use in total: held while the first person pays, given back when they do not.
  await coupon({ code: 'LAST', maxUses: 1 });
  assert.equal((await buy(one, 'LAST', 449.1)).status, 200);
  assert.match((await buy(two, 'LAST', 449.1)).body.error, /used up/);
  assert.equal((await ask(one, 'LAST')).status, 200, 'their own unfinished order does not block them');
  assert.equal((await buy(one, 'LAST', 449.1)).status, 200);
  assert.equal(await used('LAST'), 1);
  [...links.values()].at(-1).status = 'expired';
  await settleOrders();
  assert.equal(await used('LAST'), 0);
  assert.equal((await buy(two, 'LAST', 449.1)).status, 200);
  pay();
  await settleOrders();
  assert.equal(await used('LAST'), 1);
  assert.match((await ask(two, 'LAST')).body.error, /already used/);
  providers.next.razorpayFails = true;
  await buy(one, 'SAVE50', 399);
  providers.next.razorpayFails = false;
  assert.equal(await used('SAVE50'), 0, 'given back when the page could not be made');

  // Free with a coupon, or free from the start: no payment page.
  await coupon({ code: 'FREE100', value: 100 });
  const free = await buy(one, 'FREE100', 0);
  assert.deepEqual([free.body.done, free.body.user.plan.name], [true, 'Gold']);
  const zero = { plan: basic.id, months: 1, coupon: '' };
  assert.equal((await one.call('POST', '/plans/checkout', { ...zero, amount: 0 })).body.user.plan.name, 'Basic');
  assert.equal((await one.call('POST', '/plans/checkout', { ...zero, amount: 0 })).status, 400, 'a free plan cannot be stacked');

  for (const change of [{ code: 'A B' }, { code: 'X1Y', value: 101 }, { code: 'X1Y', value: 0 }, { code: 'X1Y', perUser: 0 }, { code: 'X1Y', endsOn: '2027-02-31' }]) {
    assert.equal((await admin('POST', '/admin/coupons', { type: 'percent', value: 10, ...change })).status, 400, JSON.stringify(change));
  }
  assert.equal((await admin('POST', '/admin/coupons', { code: 'save50', type: 'percent', value: 5 })).body.field, 'code');
  const { coupons } = (await admin('GET', '/admin/coupons')).body;
  const last = coupons.find(({ code }) => code === 'LAST');
  assert.equal((await admin('PUT', `/admin/coupons/${last.id}`, { code: 'LAST', type: 'amount', value: 20, maxUses: 5 })).body.coupon.used, 1, 'editing keeps the count');
  assert.equal((await admin('DELETE', `/admin/coupons/${last.id}`)).status, 204);
  assert.equal((await one.call('GET', '/admin/coupons')).status, 401);
});

test('an admin changes a user plan', async () => {
  const { call, user } = await site.signUp('given@example.com');
  const path = `/admin/users/${user.id}/plan`;
  assert.equal((await call('PUT', path, { plan: gold.id, months: 1 })).status, 401);
  const given = await admin('PUT', path, { plan: gold.id, months: 3 });
  assert.deepEqual([given.body.user.plan.name, day(given.body.user.plan.endsAt)], ['Gold', dates.addMonths(today(), 3)]);
  assert.equal((await call('GET', '/auth/me')).body.user.plan.current, true);
  const until = dates.addDays(today(), 10);
  assert.equal(day((await admin('PUT', path, { plan: basic.id, endsOn: until })).body.user.plan.endsAt), until);
  for (const body of [{ plan: gold.id, endsOn: dates.addDays(today(), -1) }, { plan: gold.id }, { plan: gold.id, months: 2 }, {}]) assert.equal((await admin('PUT', path, body)).status, 400, JSON.stringify(body));
  assert.equal((await admin('DELETE', `/admin/plans/${basic.id}`)).status, 400, 'a plan in use stays');
  assert.equal((await admin('PUT', path, { plan: null })).body.user.plan, null);
  assert.equal((await call('GET', '/auth/me')).body.user.plan, null);
  assert.match((await models.AuditLog.findOne({ action: 'Changed user plan' }).sort({ _id: -1 })).details, /Basic until .* → No plan/);
  assert.equal((await admin('POST', '/admin/integrations/razorpay/check')).body.check.ok, true);
});
