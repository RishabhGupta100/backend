import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dates, models, photoForm, providers, start } from './helpers.js';
import { saveIntegration } from '../src/services/integrations.js';
import { prepareReminders, runReminders, scheduleReminders, sendReminders } from '../src/services/reminders.js';

let site;
before(async () => { site = await start(); });
after(() => site.stop());
const inDays = (n) => dates.addDays(dates.todayIn(), n);
const medicine = (change = {}) => ({ name: 'Dolo 650', expiryDate: inDays(200), quantity: 10, ...change });
const { gemini } = providers.next;

test('scan, save, use, and keep it private', async () => {
  const { call } = await site.signUp('a@example.com');
  const off = await call('POST', '/scans', await photoForm());
  assert.equal(off.body.status, 'not_medicine', 'works without any AI key');
  assert.equal(off.body.images.length, 1);

  await saveIntegration('gemini', { enabled: true, secret: 'gemini-secret-1234', settings: { model: 'gemini-3.5-flash-lite', secondModel: 'gemini-helium', monthlyScanLimit: 4 } });
  const good = await call('POST', '/scans', await photoForm(2));
  assert.equal(good.body.status, 'saved', 'a clear reading is saved without a form');
  assert.equal(good.body.medicine.expiryDate, '2027-08-31');
  assert.equal(good.body.medicine.quantity, 1);
  assert.equal(providers.calls.gemini.length, 1, 'a clear photo costs one call');
  assert.equal(providers.calls.gemini[0].input.length, 3);

  // Unclear date: the second model is asked, and disagreement needs a person.
  gemini.push({ ...providers.sampleReading, expiry_confidence: 0.4, expiry_date: '2027-03' }, { ...providers.sampleReading, expiry_confidence: 0.95 });
  const unclear = await call('POST', '/scans', await photoForm());
  assert.equal(unclear.body.fields.needsCheck, true);
  assert.equal(unclear.body.fields.expiryDate, '2027-08');

  gemini.push({ ...providers.sampleReading, is_medicine: false });
  assert.equal((await call('POST', '/scans', await photoForm())).body.status, 'not_medicine');
  // A provider failure gives the scan back.
  gemini.push(new Error('overloaded'));
  assert.equal((await call('POST', '/scans', await photoForm())).body.status, 'failed');
  const repeat = await call('POST', '/scans', await photoForm());
  assert.equal(repeat.body.status, 'ok', 'the same batch is not saved twice');
  assert.match(repeat.body.message, /already on your shelf/);
  assert.equal((await call('POST', '/scans', await photoForm())).body.status, 'limit');

  // Switched off again: the saved key is not used, and the agent reads.
  const before = providers.calls.gemini.length;
  await saveIntegration('gemini', { enabled: false, settings: { model: 'gemini-3.5-flash-lite', monthlyScanLimit: 4 } });
  assert.equal((await call('POST', '/scans', await photoForm())).body.status, 'not_medicine');
  assert.equal(providers.calls.gemini.length, before);
  assert.equal((await models.Scan.findOne().sort({ _id: -1 })).model, 'pingpharma-agent');

  // The browser reads the photo and sends the lines it found.
  assert.equal((await call('GET', '/reader')).body.onDevice, true);
  const lines = (expiry) => ['CROZIN 650', 'Tablets', 'MFG 03/2026', expiry].map((text, i) => ({ text, score: 0.98, height: i ? 0.05 : 0.1, turn: 0, y: i * 0.12, x: [0, 1], box: { left: 0, right: 1, top: i * 0.1, bottom: i * 0.1 + 0.1 } }));
  const fromBrowser = async (...looks) => {
    const form = await photoForm();
    form.append('agentLines', JSON.stringify([looks]));
    return (await call('POST', '/scans', form)).body;
  };
  const agreed = await fromBrowser(lines('EXP 08/2028'), lines('EXP 08/2028'));
  assert.deepEqual([agreed.status, agreed.medicine?.expiryDate], ['saved', '2028-08-31']);
  const doubtful = await fromBrowser(lines('EXP 08/2028'), lines('EXP 03/2028'));
  assert.deepEqual([doubtful.status, doubtful.fields.needsCheck], ['ok', true]);
  assert.equal((await fromBrowser('not lines')).status, 'failed');

  const bad = new FormData();
  bad.append('photos', new Blob(['not an image'], { type: 'image/jpeg' }), 'x.jpg');
  assert.equal((await call('POST', '/scans', bad)).status, 400);

  const image = unclear.body.images[0];
  const saved = await call('POST', '/medicines', { name: 'Augmentin 625 Duo', expiryDate: '2027-08', manufactureDate: '2026-02', quantity: 5, images: [image], source: 'scan' });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.medicine.expiryDate, '2027-08-31');
  assert.equal((await call('GET', `/images/${image}`)).status, 200);

  const { call: stranger } = await site.signUp('b@example.com');
  const id = saved.body.medicine.id;
  assert.equal((await stranger('GET', `/images/${image}`)).status, 404);
  assert.equal((await stranger('PUT', `/medicines/${id}`, medicine())).status, 404);
  assert.equal((await stranger('POST', `/medicines/${id}/use`, { quantity: 1 })).status, 404);
  assert.equal((await stranger('DELETE', `/medicines/${id}`)).status, 404);
  const stolen = await stranger('POST', '/medicines', medicine({ images: [image] }));
  assert.deepEqual(stolen.body.medicine.images, []);

  assert.equal((await call('POST', `/medicines/${id}/use`, { quantity: 6 })).status, 400);
  assert.equal((await call('POST', `/medicines/${id}/use`, { quantity: 2 })).body.medicine.quantity, 3);
  assert.equal((await call('POST', `/medicines/${id}/use`, { quantity: 3 })).body.medicine.status, 'finished');
  assert.equal((await call('DELETE', `/medicines/${id}`)).status, 204);
  assert.equal(await models.Image.countDocuments({ _id: image }), 0);
});

test('form validation', async () => {
  const { call } = await site.signUp('v@example.com');
  for (const change of [{ name: ' ' }, { expiryDate: '2027-02-31' }, { quantity: 0 }, { quantity: '5' }, { manufactureDate: '2029-01', expiryDate: '2028-01' }]) {
    const res = await call('POST', '/medicines', medicine(change));
    assert.equal(res.status, 400, JSON.stringify(change));
    assert.ok(res.body.field);
  }
  assert.equal((await call('POST', '/auth/login', { email: { $ne: null }, password: 'x' })).status, 400);
  assert.equal((await call('POST', '/medicines', medicine(), { origin: 'https://evil.example' })).status, 403);
});

test('reminders: 7 day default, one email per run, no repeats', async () => {
  const { call, user } = await site.signUp('r@example.com');
  assert.deepEqual(user.reminders.daysBefore, [7]);
  await call('POST', '/medicines', medicine({ name: 'Later', expiryDate: inDays(8) }));
  const soon = await call('POST', '/medicines', medicine({ name: 'Soon <b>', expiryDate: inDays(7) }));
  await call('POST', '/medicines', medicine({ name: 'Old', expiryDate: inDays(-3) }));
  const list = () => call('GET', '/notifications').then((res) => res.body);
  assert.equal((await list()).unread, 2);

  await saveIntegration('brevo', { enabled: true, secret: 'brevo-secret-1234', settings: { senderEmail: 'hi@example.com', senderName: 'PingPharma' } });
  const mail = providers.calls.brevo;
  mail.length = 0;
  await models.User.updateOne({ email: 'r@example.com' }, { emailVerified: false });
  await runReminders();
  assert.equal(mail.length, 0, 'unconfirmed addresses get no reminders');

  await models.User.updateOne({ email: 'r@example.com' }, { emailVerified: true });
  providers.next.brevoFails = true;
  await runReminders();
  providers.next.brevoFails = false;
  await Promise.all([runReminders(), runReminders()]);
  await runReminders();
  assert.equal(mail.length, 1, 'retried after a failure, then sent exactly once');
  assert.match(mail[0].htmlContent, /Soon &lt;b&gt;/);
  assert.match(mail[0].htmlContent, /Old/);
  assert.doesNotMatch(mail[0].htmlContent, /Later/);
  assert.equal((await list()).notifications.length, 2);

  const id = soon.body.medicine.id;
  assert.equal((await call('POST', `/medicines/${id}/snooze`, { days: 15 })).status, 400);
  assert.equal((await call('POST', `/medicines/${id}/snooze`, { days: 3 })).status, 200);
  assert.equal((await list()).unread, 1);
  await call('PATCH', '/account', { reminders: { daysBefore: [30, 7], email: true } });
  assert.equal((await list()).unread, 2, 'a wider window picks up "Later"');
  await call('POST', '/notifications/read', {});
  assert.equal((await list()).unread, 0);
});

test('midnight stores, 9 am sends, and neither a sign-in nor a restart sends anything', async () => {
  const { call } = await site.signUp('nine@example.com');
  const { id } = await models.User.findOne({ email: 'nine@example.com' });
  // Saved before its reminder was due, so only the jobs can find it.
  await models.Medicine.create({ user: id, name: 'Midnight', expiryDate: inDays(7), quantity: 1 });
  const snoozed = await models.Medicine.create({ user: id, name: 'Snoozed', expiryDate: inDays(6), quantity: 1 });
  const mail = providers.calls.brevo;
  mail.length = 0;
  const waiting = () => models.Notification.countDocuments({ user: id, 'email.status': 'pending' });

  const jobs = await scheduleReminders();
  const times = jobs.map((job) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(job.getNextRun()));
  jobs.forEach((job) => job.destroy());
  assert.deepEqual(times, ['00:00', '09:00']);
  assert.deepEqual([await waiting(), mail.length], [2, 0], 'starting the server stores, and sends nothing');
  assert.equal((await prepareReminders()).notifications, 0, 'stored once');

  assert.equal((await call('POST', '/auth/login', { email: 'nine@example.com', password: 'correct-horse' })).status, 200);
  assert.equal((await call('GET', '/notifications')).body.unread, 2);
  assert.equal(mail.length, 0, 'signing in sends nothing');

  await call('POST', `/medicines/${snoozed.id}/snooze`, { days: 2 });
  await sendReminders();
  await sendReminders();
  const mine = mail.filter(({ to }) => to[0].email === 'nine@example.com');
  assert.equal(mine.length, 1);
  assert.match(mine[0].htmlContent, /Midnight/);
  assert.doesNotMatch(mine[0].htmlContent, /Snoozed/, 'snoozed after midnight');
  assert.equal(await waiting(), 0);
});

test('email codes and password reset', async () => {
  const mail = providers.calls.brevo;
  mail.length = 0;
  const call = site.client();
  const reg = await call('POST', '/auth/register', { name: 'Asha', email: 'c@example.com', password: 'correct-horse', timezone: 'Asia/Kolkata' });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.requiresVerification, true);
  assert.equal((await call('GET', '/auth/me')).status, 401, 'unverified user has no session yet');

  const blockedLogin = await call('POST', '/auth/login', { email: 'c@example.com', password: 'correct-horse' });
  assert.equal(blockedLogin.status, 403);
  assert.equal(blockedLogin.body.code, 'unverified');
  assert.equal((await call('POST', '/auth/resend-otp', { email: 'c@example.com' })).status, 429, 'resend cooldown enforced');

  const code = () => mail.at(-1).subject.slice(0, 6);
  const verified = await call('POST', '/auth/verify-otp', { email: 'c@example.com', code: code() });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.user.emailVerified, true);
  assert.equal((await call('GET', '/auth/me')).status, 200, 'verified user is signed in immediately without admin approval');

  const sentBeforeReset = mail.length;
  const anyone = site.client();
  const missing = await anyone('POST', '/auth/forgot', { email: 'nobody@example.com' });
  assert.equal(missing.status, 404, 'non-existent email rejected without sending email');
  assert.equal(mail.length, sentBeforeReset, 'no email sent for non-existent address');
  await anyone('POST', '/auth/forgot', { email: 'c@example.com' });
  assert.equal(mail.length, sentBeforeReset + 1);
  const wrong = code() === '000000' ? '000001' : '000000';
  const reset = (value) => anyone('POST', '/auth/reset', { email: 'c@example.com', code: value, password: 'new-password-1' });
  assert.equal((await reset(wrong)).status, 400);
  assert.equal((await reset(code())).status, 200);
  assert.equal((await reset(code())).status, 400, 'a code works once');
  assert.equal((await call('GET', '/auth/me')).status, 401, 'other devices are signed out');

  const change = (body) => anyone('POST', '/account/password', { current: 'new-password-1', password: 'new-password-2', ...body });
  assert.equal((await change({})).status, 400, 'a password change needs a code');
  assert.equal((await change({ code: '123456' })).status, 400, 'no code was sent yet');
  assert.equal((await anyone('POST', '/account/password/send-otp', { password: 'wrong' })).status, 400);
  const passwordOtp = await anyone('POST', '/account/password/send-otp', { password: 'new-password-1' });
  assert.deepEqual([passwordOtp.status, passwordOtp.body.email], [200, 'c@example.com']);
  assert.match(mail.at(-1).subject, /password change code/);
  assert.equal((await anyone('POST', '/account/password/send-otp', { password: 'new-password-1' })).status, 429, 'resend cooldown enforced');
  assert.equal((await change({ code: code() === '000000' ? '000001' : '000000' })).status, 400);
  assert.equal((await change({ code: code(), current: 'wrong' })).status, 400);
  const otherDevice = site.client();
  assert.equal((await otherDevice('POST', '/auth/login', { email: 'c@example.com', password: 'new-password-1' })).status, 200);
  assert.equal((await change({ code: code() })).status, 204);
  assert.equal((await anyone('GET', '/auth/me')).status, 200, 'this device stays signed in');
  assert.equal((await otherDevice('GET', '/auth/me')).status, 401, 'other devices are signed out');
  assert.equal((await otherDevice('POST', '/auth/login', { email: 'c@example.com', password: 'new-password-1' })).status, 401);
  assert.equal((await otherDevice('POST', '/auth/login', { email: 'c@example.com', password: 'new-password-2' })).status, 200);

  await anyone('POST', '/medicines', medicine());
  assert.equal((await anyone('POST', '/account/delete/send-otp', { password: 'wrong' })).status, 400);
  const delOtpSent = await anyone('POST', '/account/delete/send-otp', { password: 'new-password-2' });
  assert.equal(delOtpSent.status, 200);
  const delCode = mail.at(-1).subject.slice(0, 6);
  const delWrong = delCode === '111111' ? '222222' : '111111';
  assert.equal((await anyone('POST', '/account/delete', { password: 'new-password-2', code: delWrong })).status, 400);
  assert.equal((await anyone('POST', '/account/delete', { password: 'wrong', code: delCode })).status, 400);
  assert.equal((await anyone('POST', '/account/delete', { password: 'new-password-2', code: delCode })).status, 204);
  assert.equal((await anyone('GET', '/auth/me')).status, 401);
});

test('a code stops working and locks after five wrong tries', async () => {
  const call = site.client();
  await call('POST', '/auth/register', { name: 'Gita', email: 'g@example.com', password: 'correct-horse', timezone: 'Asia/Kolkata' });
  const code = providers.calls.brevo.at(-1).subject.slice(0, 6);
  const wrong = code === '111111' ? '222222' : '111111';
  for (let i = 0; i < 4; i += 1) assert.equal((await call('POST', '/auth/verify-otp', { email: 'g@example.com', code: wrong })).status, 400);
  assert.equal((await call('POST', '/auth/verify-otp', { email: 'g@example.com', code: wrong })).status, 429);
  assert.equal((await call('POST', '/auth/verify-otp', { email: 'g@example.com', code })).status, 429);
});
