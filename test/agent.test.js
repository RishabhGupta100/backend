import './env.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { samples } from './agent-samples.js';
import { runAgent } from '../src/agent/index.js';
import { parsePack, readDate } from '../src/agent/parse.js';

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

  const years = at(['Mfg.Date', 0.31, 0.563, 0.014], ['05/2024', 0.42, 0.56, 0.022], ['Exp.Date:5Yearsfromthedateofmfg', 0.31, 0.647, 0.015]);
  assert.deepEqual([years.manufactureDate, years.expiryDate, years.needsCheck], ['2024-05', '2029-04', true], 'life in years');

  const maker = at(['Lubrifresh', 0.1, 0.325, 0.019], ['SAPIENT', 0.14, 0.5, 0.023], ['LABORATORIES PVT.LTD', 0.14, 0.515, 0.011]);
  assert.equal(maker.name, 'Lubrifresh', 'the maker is not the medicine');
  assert.equal(at(['MFG1018EXP1021', 0.2, 0.8, 0.03]).expiryDate, '2021-10');
});

test('two looks must agree before the agent is sure', async () => {
  const pack = (expiry) => page([line('CROZIN 650', 0.1), 'Tablets', 'MFG 03/2026', expiry]);
  const looks = (first, second) => async (_, { enhance }) => pack(enhance ? second : first);
  assert.equal((await runAgent(['x'], looks('EXP 08/2028', 'EXP 08/2028'))).sure, true);
  const doubt = await runAgent(['x'], looks('EXP 08/2028', 'EXP 03/2028'));
  assert.deepEqual([doubt.sure, doubt.fields.needsCheck, doubt.fields.expiryDate], [false, true, '2028-08']);
  const once = await runAgent(['x'], looks('', 'EXP 08/2028'));
  assert.deepEqual([once.sure, once.fields.expiryDate], [false, '2028-08']);
});

test('reads drawn packs with the real model', async () => {
  for (const { id, photo, want } of samples) {
    const { sure, fields } = await runAgent([await photo()]);
    if (want.none) {
      assert.equal(sure, false, id);
      continue;
    }
    assert.match(fields.name, want.name, id);
    if (want.expiry) assert.equal(fields.expiryDate, want.expiry, id);
    assert.equal(fields.manufactureDate, want.made, id);
    assert.equal(fields.batchNo, want.batch ?? '', id);
    if (want.mrp) assert.equal(fields.mrp, want.mrp, id);
    assert.equal(sure, !want.check, id);
  }
});
