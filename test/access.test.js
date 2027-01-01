import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dates, models, photoForm, providers, start } from './helpers.js';
import { saveIntegration } from '../src/services/integrations.js';
import { sendReminders } from '../src/services/reminders.js';
import { whatsappNumber } from '../src/services/whatsapp.js';

let site;
let admin;
before(async () => { site = await start(); admin = await site.signInAdmin('admin'); });
after(() => site.stop());
const inDays = (n) => dates.addDays(dates.todayIn(), n);
const medicine = (name, change = {}) => ({ name, expiryDate: inDays(200), quantity: 5, ...change });
const plan = (body) => admin('POST', '/admin/plans', { active: true, prices: [{ months: 1, price: 100 }], ...body }).then((res) => res.body.plan);
const give = (user, id) => admin('PUT', `/admin/users/${user.id}/plan`, id ? { plan: id, months: 1 } : { plan: null });
const mail = providers.calls.brevo;

test('the shelf holds 50 without a plan, and what the admin says', async () => {
  const { call, user } = await site.signUp('shelf@example.com');
  assert.deepEqual((await call('GET', '/plans/access')).body.shelf, { used: 0, limit: 50 });
  assert.equal((await call('PUT', '/admin/free-plan', { shelfLimit: 9, reminderEmails: 1, whatsapp: false })).status, 401);
  assert.equal((await admin('PUT', '/admin/free-plan', { shelfLimit: 0, reminderEmails: 1, whatsapp: false })).status, 400);
  assert.equal((await admin('PUT', '/admin/free-plan', { shelfLimit: 3, reminderEmails: 1, whatsapp: false })).body.free.shelfLimit, 3);

  const first = await call('POST', '/medicines', medicine('One'));
  const many = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((name) => call('POST', '/medicines', medicine(name))));
  assert.deepEqual(many.map(({ status }) => status).sort(), [201, 201, 403, 403, 403], 'adding at the same moment does not pass the limit');
  const full = many.find(({ status }) => status === 403).body;
  assert.deepEqual([full.code, full.limit], ['shelf_full', 3]);
  assert.equal((await call('POST', '/scans', await photoForm())).body.code, 'shelf_full', 'no photo is read for a full shelf');

  const path = `/medicines/${first.body.medicine.id}`;
  assert.equal((await call('PUT', path, medicine('One, edited'))).status, 200, 'a full shelf can still be edited');
  await call('POST', `${path}/finish`);
  assert.equal((await call('POST', '/medicines', medicine('F'))).status, 201, 'finishing makes room');
  assert.equal((await call('PUT', path, medicine('One'))).status, 403, 'a finished one cannot slip back in');

  const gold = await plan({ name: 'Gold', shelfLimit: 5 });
  await give(user, gold.id);
  assert.equal((await call('GET', '/plans/access')).body.shelf.limit, 5);
  assert.equal((await call('PUT', path, medicine('One'))).status, 200);
  await give(user, null);
  assert.deepEqual((await call('GET', '/plans/access')).body.shelf, { used: 4, limit: 3 }, 'nothing is deleted when a plan ends');
  assert.equal((await call('POST', '/medicines', medicine('G'))).status, 403);
  assert.equal((await site.client()('POST', '/discover/search', { q: 'dolo' })).status, 200, 'search needs no plan');
});

test('extra reminder emails need a plan and a code', async () => {
  const { call, user } = await site.signUp('mails@example.com');
  const ask = (email) => call('POST', '/account/reminder-emails/send-otp', { email });
  assert.equal((await ask('staff@example.com')).body.code, 'email_limit');
  const team = await plan({ name: 'Team', reminderEmails: 2 });
  await give(user, team.id);
  assert.equal((await ask('MAILS@example.com')).body.field, 'email');
  mail.length = 0;
  assert.equal((await ask('Staff@example.com')).status, 200);
  assert.equal(mail[0].to[0].email, 'staff@example.com');
  const code = mail[0].subject.slice(0, 6);
  assert.equal((await call('POST', '/account/email/verify', { code })).status, 400, 'the code cannot move the account');
  assert.equal((await call('POST', '/account/reminder-emails', { code: code === '000000' ? '000001' : '000000' })).status, 400);
  assert.deepEqual((await call('POST', '/account/reminder-emails', { code })).body.emails, ['staff@example.com']);
  assert.equal((await ask('third@example.com')).body.code, 'email_limit');

  const sendDue = async (name) => {
    await call('POST', '/medicines', medicine(name, { expiryDate: inDays(5) }));
    mail.length = 0;
    await sendReminders();
    return mail.map(({ to }) => to.map(({ email }) => email));
  };
  assert.deepEqual(await sendDue('First'), [['mails@example.com', 'staff@example.com']]);
  await give(user, null);
  assert.deepEqual(await sendDue('Second'), [['mails@example.com']], 'only the own address after the plan ends');
  assert.deepEqual((await call('DELETE', '/account/reminder-emails', { email: 'staff@example.com' })).body.emails, []);
});

test('WhatsApp reminders go only to people whose plan has them', async () => {
  assert.deepEqual(['98100 12345', '098100-12345', '+91 98100 12345', '+1 415 555 0100', '12345', 'abc'].map(whatsappNumber), ['919810012345', '919810012345', '919810012345', '14155550100', null, null]);
  const { call, user } = await site.signUp('wa@example.com');
  const set = (body) => call('PUT', '/account/whatsapp', body);
  assert.equal((await call('GET', '/plans/access')).body.whatsapp.allowed, false);
  assert.equal((await set({ on: true, number: '9810012345' })).body.code, 'not_in_plan');
  const pro = await plan({ name: 'Pro', whatsapp: true });
  await give(user, pro.id);
  assert.equal((await set({ on: true, number: '12' })).body.field, 'number');
  assert.equal((await set({ on: true, number: '98100 12345' })).body.number, '919810012345');
  const sent = providers.calls.whatsapp;
  await call('POST', '/medicines', medicine('Dolo\n650', { expiryDate: inDays(5) }));
  await sendReminders();
  assert.equal(sent.length, 0, 'waits while WhatsApp is not set up');
  await saveIntegration('whatsapp', { enabled: true, secret: 'meta-token-123456', settings: { phoneNumberId: '1234567890', templateName: 'medicine_reminder', templateLanguage: 'en' } });
  await give(user, null);
  await sendReminders();
  assert.equal(sent.length, 0, 'not without the plan');
  await give(user, pro.id);
  await Promise.all([sendReminders(), sendReminders()]);
  await sendReminders();
  assert.equal(sent.length, 1, 'once');
  assert.deepEqual([sent[0].to, sent[0].template.name, sent[0].template.language.code], ['919810012345', 'medicine_reminder', 'en']);
  const values = sent[0].template.components[0].parameters.map(({ text }) => text);
  assert.deepEqual(values.slice(0, 2), ['Asha', '1 medicine expiring soon']);
  assert.match(values[2], /^Dolo 650 \(/);
  await give(user, null);
  assert.equal((await set({ on: false })).body.on, false, 'can be turned off without a plan');
  assert.equal((await admin('POST', '/admin/integrations/whatsapp/check')).body.check.ok, true);
});
