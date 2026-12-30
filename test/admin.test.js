import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { models, start } from './helpers.js';
import { loadIntegration } from '../src/services/integrations.js';

let site;
before(async () => { site = await start(); });
after(() => site.stop());

test('each role reaches only what it should', async () => {
  const { user, call: customer } = await site.signUp('u@example.com');
  const checks = [
    ['GET', '/admin/overview', 'super_admin admin support analyst'],
    ['GET', '/admin/users', 'super_admin admin support'],
    ['PATCH', `/admin/users/${user.id}`, 'super_admin admin', { status: 'active' }],
    ['GET', '/admin/integrations', 'super_admin admin'],
    ['GET', '/admin/audit', 'super_admin admin'],
    ['GET', '/admin/team', 'super_admin'],
    ['PUT', '/admin/integrations/brevo', 'super_admin', { secret: 'brevo-key-abcd1234', settings: { senderEmail: 'a@b.co', senderName: 'X' } }],
    ['DELETE', `/admin/users/${user.id}`, 'super_admin', { confirmEmail: 'u@example.com' }],
  ];
  const roles = ['analyst', 'support', 'admin', 'super_admin'];
  const calls = Object.fromEntries(await Promise.all(roles.map(async (role) => [role, await site.signInAdmin(role)])));
  for (const [method, path, allowed, body] of checks) {
    assert.equal((await customer(method, path, body)).status, 401, `customer ${path}`);
    for (const role of roles) {
      const { status } = await calls[role](method, path, body);
      assert.equal(status < 300, allowed.split(' ').includes(role), `${role} ${method} ${path} gave ${status}`);
    }
  }
});

test('API keys are encrypted and never sent back', async () => {
  const call = async (...args) => (await admin(...args));
  const admin = site.client();
  await admin('POST', '/admin/login', { email: 'super_admin@example.com', password: 'admin-password' });
  const secret = 'AIzaSecretValue-9876';
  const settings = { model: 'gemini-3.5-flash-lite', secondModel: '', monthlyScanLimit: 300 };
  const saved = await call('PUT', '/admin/integrations/gemini', { secret, settings });
  assert.equal(saved.status, 200);
  assert.ok(!JSON.stringify(saved.body).includes(secret));
  assert.equal(saved.body.integrations[0].secretHint, '••••9876');
  assert.ok(!JSON.stringify(await models.Integration.find().select('+secret').lean()).includes(secret));
  await call('PUT', '/admin/integrations/gemini', { settings: { ...settings, monthlyScanLimit: 50 } });
  assert.equal((await loadIntegration('gemini')).secret, secret, 'editing settings keeps the key');
  assert.equal((await call('POST', '/admin/integrations/gemini/check')).body.check.ok, true);
  await call('PUT', '/admin/integrations/gemini', { settings, enabled: false });
  assert.equal(await loadIntegration('gemini'), null, 'switched off: the key is kept but not used');
  const listed = await call('GET', '/admin/integrations/gemini/models');
  assert.deepEqual(listed.body.models.map(({ value }) => value), ['gemini-3.5-flash-lite', 'gemini-9-flash'], 'only models that read photos');
  assert.equal((await call('GET', '/admin/integrations/brevo/models')).status, 400);
  assert.equal((await call('PUT', '/admin/integrations/gemini', { settings: { ...settings, model: '../x' } })).status, 400);
  assert.equal((await call('PUT', '/admin/integrations/__proto__', { settings })).status, 404);
  assert.ok(!JSON.stringify((await call('GET', '/admin/audit')).body).includes(secret));
});

test('team members must replace their temporary password', async () => {
  const owner = site.client();
  await owner('POST', '/admin/login', { email: 'super_admin@example.com', password: 'admin-password' });
  const added = await owner('POST', '/admin/team', { name: 'New', email: 'new@example.com', role: 'admin' });
  assert.equal(added.status, 201);
  const member = site.client();
  const login = await member('POST', '/admin/login', { email: 'new@example.com', password: added.body.temporaryPassword });
  assert.equal(login.body.admin.mustChangePassword, true);
  assert.equal((await member('GET', '/admin/users')).status, 403);
  await member('POST', '/admin/password', { current: added.body.temporaryPassword, password: 'my-own-password' });
  assert.equal((await member('GET', '/admin/users')).status, 200);

  const { body } = await owner('GET', '/admin/team');
  const me = body.team.find((item) => item.email === 'super_admin@example.com');
  assert.equal((await owner('PATCH', `/admin/team/${me.id}`, { role: 'analyst' })).status, 400);
  await owner('PATCH', `/admin/team/${added.body.member.id}`, { status: 'suspended' });
  assert.equal((await member('GET', '/admin/users')).status, 401, 'suspending signs them out');
});

test('suspending a user signs them out', async () => {
  const { call, user } = await site.signUp('s@example.com');
  const owner = site.client();
  await owner('POST', '/admin/login', { email: 'super_admin@example.com', password: 'admin-password' });
  await owner('PATCH', `/admin/users/${user.id}`, { status: 'suspended' });
  assert.equal((await call('GET', '/medicines')).status, 401);
  assert.equal((await call('POST', '/auth/login', { email: 's@example.com', password: 'correct-horse' })).status, 403);
});
