import './env.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateSeen } from '../src/agent/index.js';
import { parsePack, readDate, shelfLife } from '../src/agent/parse.js';

const line = (text, height = 0.05, score = 0.98) => ({ text, score, height, turn: 0, y: 0, x: [0, 1], box: { left: 0, right: 1, top: 0, bottom: 0.1 } });
/** Puts lines one under the other, as on a pack. */
const page = (lines) => lines.map((item, i) => ({ ...(typeof item === 'string' ? line(item) : item), y: i * 0.12 }));
const read = (...lines) => parsePack([{ photo: 0, lines: page(lines) }]).fields;

test('printed dates', () => {
  for (const [text, value] of [
    ['08/2027', '2027-08'], ['08/27', '2027-08'], ['8-2027', '2027-08'], ['AUG 2027', '2027-08'], ['AUG.27', '2027-08'], ['AUG27', '2027-08'],
    ['14/02/2029', '2029-02-14'], ['14.02.29', '2029-02-14'], ['14 FEB 2029', '2029-02-14'], ['2027-08', '2027-08'], ['2027-08-05', '2027-08-05'], ['SEPT 2027', '2027-09'],
  ]) assert.equal(readDate(text)?.value, value, text);
  assert.deepEqual([readDate('O8/2O27').value, readDate('O8/2O27').fixed], ['2027-08', true], 'letters taken as digits are flagged');
  for (const text of ['13/2027', '31/02/2027', 'PT4821', '650 mg', '32.50', '']) assert.equal(readDate(text), null, text);
});

test('labels, tables and traps', () => {
  const licence = read(line('CROZIN 650', 0.1), 'Mfg. Lic. No.: 05/2011', 'B.No. A12 MFG 03/26 EXP 02/28');
  assert.deepEqual([licence.manufactureDate, licence.expiryDate, licence.batchNo, licence.needsCheck], ['2026-03', '2028-02', 'A12', false]);
  const table = read('Batch No.   Mfg. Date   Exp. Date', 'KS118B   03/2026   02/2028');
  assert.deepEqual([table.manufactureDate, table.expiryDate], ['2026-03', '2028-02']);
  assert.equal(read('B.No.PT4821MFG.03/2026EXP.08/2028').expiryDate, '2028-08');
  assert.equal(read('USE BEFORE: DEC 2027').expiryDate, '2027-12');

  for (const [why, ...lines] of [
    ['no label', '03/2026', '08/2028'],
    ['two expiry dates', 'EXP 08/2028', 'EXP 09/2028'],
    ['expiry before manufacture', 'MFG 08/2028', 'EXP 03/2026'],
    ['letters in the date', 'EXP O8/2O28'],
    ['weak reading', line('EXP 08/2028', 0.05, 0.6)],
    ['shelf life only', 'Mfg 05/2026', 'Best before 24 months from manufacture'],
    ['nothing', 'CROZIN 650'],
  ]) assert.equal(read(...lines).needsCheck, true, why);
  assert.equal(read('03/2026', '08/2028').expiryDate, '2028-08');
  assert.equal(read('Mfg 05/2026', 'Best before 24 months').expiryDate, '2028-04', 'the month of manufacture counts');
});

test('shelf life printed instead of an expiry date', () => {
  for (const [text, months] of [
    ['Best before 24 months from manufacture', 24], ['Best Use before date - 24 months from MFD', 24], ['Rest Usebefore date-24monthsfrom MFD', 24],
    ['BEST BEFORE THREE YEARS', 36], ['Shelf life of this product: 18 months', 18], ['24 (Twenty four) months from the date of manufacture', 24], ['36 months from packaging', 36],
    ['Use within 1 month of opening', undefined], ['Once opened, use within 6 months', undefined], ['Keep out of reach of children', undefined],
    ['Use within 1 month after opening. Best before 24 months', 24],
  ]) assert.equal(shelfLife(text)?.months, months, text);

  const powder = read('character before manufactured on (MFD)', 'Best Use before date - 24 months from MFD', 'B.NO.11/11/26C6F;~F15/-', 'MFDK11/26:USPF0.30/g');
  assert.deepEqual([powder.manufactureDate, powder.expiryDate, powder.needsCheck], ['2026-11', '2028-10', true], 'factory letter before the date, and a date as batch number');
  assert.equal(read('Mfg 15/02/2026', 'Best before 24 months').expiryDate, '2028-02-14', 'a printed day is kept');
  assert.equal(read('Mfg 05/2026', 'Use within 1 month of opening').expiryDate, '');
  const clear = read('MFG 03/2026', 'EXP 02/2028', 'Best before 24 months');
  assert.deepEqual([clear.expiryDate, clear.needsCheck], ['2028-02', false], 'a clear expiry date comes first');
  assert.equal(read('MFG 03/2026', line('EXP 02/2023', 0.05, 0.6), 'Best before 24 months').expiryDate, '2028-02', 'a doubtful one does not');
  assert.equal(read('B.NO. 11/11/26', 'MRP 75').expiryDate, '');
});

/** A piece of text at a place on the pack: [text, left, y, height, turn]. */
const at = (...pieces) => parsePack([{ photo: 0, lines: pieces.map(([text, left, y, height = 0.02, turn = 0]) => ({ ...line(text, height), x: [left, left + text.length * height * 0.5], y, turn })) }]).fields;

test('layouts seen on real packs', () => {
  const strip = at(
    ['DARTGLIP-M', 0.3, -0.23, 0.028, 270], ['(Extended Release) Tablets IP', 0.27, -0.27, 0.031, 270], ['Metformin HCI', 0.27, -0.1, 0.03, 270],
    ['DARTGLIP-M', 0.08, 0.49, 0.015], ['B.No.AT2609025', 0.1, 0.53, 0.015], ['Mfg.Date.09-2026', 0.1, 0.55, 0.015], ['Expiry Date.08-2028', 0.1, 0.57, 0.015],
  );
  assert.deepEqual([strip.name, strip.batchNo, strip.manufactureDate, strip.expiryDate, strip.needsCheck], ['DARTGLIP-M', 'AT2609025', '2026-09', '2028-08', false], 'brand printed sideways');

  const table = at(['B.NO', 0.1, 0.593, 0.016], ['MFG.DATEEXPIRY DAT', 0.16, 0.593, 0.016], ['PUE26030.SEP.2026AUG.2028', 0.1, 0.609, 0.016], ['M.R.P.Rs.156.95', 0.1, 0.626, 0.016]);
  assert.deepEqual([table.batchNo, table.manufactureDate, table.expiryDate, table.mrp], ['PUE26030', '2026-09', '2028-08', 156.95], 'labels above values, gaps lost');

  const shifted = at(['Lot No.:', 0, 0.346, 0.023], ['08/08/26', 0.11, 0.36, 0.025], ['Pkd.:', 0, 0.371, 0.022], ['30/01/28', 0.11, 0.39, 0.024], ['Use By:', 0, 0.4, 0.024]);
  assert.deepEqual([shifted.manufactureDate, shifted.expiryDate, shifted.batchNo], ['2026-08-08', '2028-01-30', ''], 'values printed out of line with labels');

  const lower = at(['Batch No.', 1.69, 0.076, 0.092], ['Mfg. Date', 1.69, 0.231, 0.101], ['Expiry Date', 1.69, 0.383, 0.089], ['M.R.P.', 1.69, 0.53, 0.092], ['TT-578', 2.3, 0.158, 0.076], ['06/26', 2.3, 0.27, 0.07], ['05/28', 2.3, 0.37, 0.07], ['152.00', 2.4, 0.47, 0.07]);
  assert.deepEqual([lower.batchNo, lower.manufactureDate, lower.expiryDate, lower.mrp], ['TT-578', '2026-06', '2028-05', 152], 'values half a line lower than labels');

  const years = at(['Mfg.Date', 0.31, 0.563, 0.014], ['05/2024', 0.42, 0.56, 0.022], ['Exp.Date:5Yearsfromthedateofmfg', 0.31, 0.647, 0.015]);
  assert.deepEqual([years.manufactureDate, years.expiryDate, years.needsCheck], ['2024-05', '2029-04', true], 'life in years');

  const maker = at(['Lubrifresh', 0.1, 0.325, 0.019], ['SAPIENT', 0.14, 0.5, 0.023], ['LABORATORIES PVT.LTD', 0.14, 0.515, 0.011]);
  assert.equal(maker.name, 'Lubrifresh', 'the maker is not the medicine');
  assert.equal(at(['MFG1018EXP1021', 0.2, 0.8, 0.03]).expiryDate, '2021-10');
});

test('two looks must agree before the agent is sure', () => {
  const pack = (expiry) => page([line('CROZIN 650', 0.1), 'Tablets', 'MFG 03/2026', expiry]);
  const looks = (...dates) => evaluateSeen([dates.map(pack)]);
  assert.equal(looks('EXP 08/2028', 'EXP 08/2028').sure, true);
  const doubt = looks('EXP 08/2028', 'EXP 03/2028');
  assert.deepEqual([doubt.sure, doubt.fields.needsCheck, doubt.fields.expiryDate], [false, true, '2028-08']);
  const once = looks('', 'EXP 08/2028');
  assert.deepEqual([once.sure, once.fields.expiryDate], [false, '2028-08']);
});
