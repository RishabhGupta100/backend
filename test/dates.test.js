// config.js needs these before anything is imported
import './env.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysBetween, resolvePrintedDate, todayIn } from '../src/lib/dates.js';
import { dueStage } from '../src/services/reminders.js';

test('a printed expiry month lasts until its final day', () => {
  assert.equal(resolvePrintedDate('2028-02', 'end').date, '2028-02-29');
  assert.equal(resolvePrintedDate('2027-08', 'end').date, '2027-08-31');
  assert.equal(resolvePrintedDate('2027-08', 'start').date, '2027-08-01');
  assert.equal(resolvePrintedDate('2027-02-30', 'end'), null);
  assert.equal(resolvePrintedDate('2027-13', 'end'), null);
});

test('today follows the user time zone', () => {
  const lateUtc = new Date('2026-12-31T20:00:00Z');
  assert.equal(todayIn('Asia/Kolkata', lateUtc), '2027-01-01');
  assert.equal(todayIn('UTC', lateUtc), '2026-12-31');
  assert.equal(daysBetween('2026-12-29', '2027-01-05'), 7);
});

test('reminder stages', () => {
  const medicine = { _id: 'm', status: 'active', expiryDate: '2027-01-31', snoozedUntil: null, reminderDays: null };
  const stage = (today, change = {}, days = [30, 7]) => dueStage({ ...medicine, ...change }, days, today);
  assert.equal(stage('2026-12-31'), null);
  assert.match(stage('2027-01-01').key, /:30$/);
  assert.match(stage('2027-01-10').key, /:30$/, 'a missed day is caught up');
  assert.match(stage('2027-01-24').key, /:7$/);
  assert.equal(stage('2027-01-31').daysLeft, 0);
  assert.equal(stage('2027-02-01').kind, 'expired');
  assert.equal(stage('2027-01-24', { snoozedUntil: '2027-01-28' }), null);
  assert.match(stage('2027-01-28', { snoozedUntil: '2027-01-28' }).key, /snooze/);
  assert.equal(stage('2027-01-24', { status: 'finished' }), null);
  assert.equal(stage('2027-01-10', { reminderDays: 15 }), null, 'a medicine setting replaces the default');
});
