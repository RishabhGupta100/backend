import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { models, start } from './helpers.js';

let site;
before(async () => { site = await start(); });
after(() => site.stop());

test('admins create, change and delete plans', async () => {
  const { call: customer } = await site.signUp('p@example.com');
  const admin = await site.signInAdmin('admin');
  const plan = { name: 'Gold', description: 'For shops', features: ['Unlimited medicines'], badge: 'Most popular', active: true, position: 2, prices: [{ months: 12, price: 4999, oldPrice: 5988 }, { months: 1, price: 499.5 }] };
  for (const [method, path] of [['GET', ''], ['POST', ''], ['PUT', '/' + 'a'.repeat(24)], ['DELETE', '/' + 'a'.repeat(24)]]) {
    assert.equal((await customer(method, '/admin/plans' + path, method === 'GET' ? undefined : plan)).status, 401, method);
  }
  const made = await admin('POST', '/admin/plans', plan);
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.plan.prices, [{ months: 1, price: 499.5, oldPrice: null }, { months: 12, price: 4999, oldPrice: 5988 }]);

  const same = await admin('POST', '/admin/plans', { ...plan, name: 'gold ' });
  assert.deepEqual([same.status, same.body.field], [409, 'name']);
  for (const change of [{ name: ' ' }, { prices: [] }, { prices: [{ months: 2, price: 5 }] }, { prices: [{ months: 1, price: -1 }] }, { prices: [{ months: 1, price: 1.234 }] }, { prices: [{ months: 1, price: 10, oldPrice: 10 }] }, { prices: [{ months: 1, price: 1 }, { months: 1, price: 2 }] }, { position: 0 }]) {
    assert.equal((await admin('POST', '/admin/plans', { ...plan, name: 'Other', ...change })).status, 400, JSON.stringify(change));
  }
  await admin('POST', '/admin/plans', { ...plan, name: 'Basic', position: 1 });
  const path = '/admin/plans/' + made.body.plan.id;
  assert.equal((await admin('PUT', path, { ...plan, name: 'BASIC' })).status, 409);
  const edited = await admin('PUT', path, { ...plan, name: 'GOLD', active: false, prices: [{ months: 3, price: 0 }] });
  assert.deepEqual([edited.status, edited.body.plan.name, edited.body.plan.active, edited.body.plan.prices.length], [200, 'GOLD', false, 1]);
  assert.deepEqual((await admin('GET', '/admin/plans')).body.plans.map(({ name }) => name), ['Basic', 'GOLD']);
  assert.equal((await admin('DELETE', path)).status, 204);
  assert.equal((await admin('PUT', path, plan)).status, 404);
  assert.equal(await models.AuditLog.countDocuments({ action: /plan$/ }), 4);
});
