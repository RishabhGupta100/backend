import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closest, productKey, readQuery, relevance, searchTerms, sound, words } from '../src/lib/names.js';

test('one medicine, many ways to write it', () => {
  const key = productKey({ name: 'Dolo 650' });
  for (const name of ['DOLO-650', 'dolo650', 'Dolo 650mg', 'Dolo 650 MG Tablets', ' Dolo  650 tab ']) assert.equal(productKey({ name, form: 'tablet' }), key, name);
  assert.notEqual(productKey({ name: 'Dolo 500' }), key);
  assert.notEqual(productKey({ name: 'Crocin', form: 'syrup' }), productKey({ name: 'Crocin', form: 'tablet' }));
  assert.notEqual(productKey({ name: 'Paracetamol', composition: 'Paracetamol 500 mg' }), productKey({ name: 'Paracetamol', composition: 'Paracetamol 650 mg' }));
  assert.deepEqual(words('Vitamin B12 1,500mcg Inj.'), ['vitamin', 'b12', '1500', 'mcg', 'injection']);
  assert.deepEqual(words('Betadine 7.5% oint'), ['betadine', '7.5', 'ointment']);
  assert.ok(searchTerms({ name: 'Pan-D', composition: 'Domperidone', form: 'capsule' }).includes('pand'));
  assert.deepEqual(words('पैरासिटामोल 500'), ['पैरासिटामोल'.normalize('NFKD'), '500']);
});

test('searches that are too general are refused', () => {
  for (const text of ['500', '500 mg', 'syrup', 'tablet', 'x', '5 ml', '   ']) assert.equal(readQuery(text).usable, false, text);
  for (const text of ['pan', 'dolo', 'pan 40', 'b12', 'ors']) assert.equal(readQuery(text).usable, true, text);
});

test('spelling', () => {
  const known = ['paracetamol', 'crocin', 'amoxycillin', 'azithromycin', 'augmentin', 'combiflam', 'cetirizine', 'dolo'];
  for (const [typed, right] of [['paracitamol', 'paracetamol'], ['parcetamol', 'paracetamol'], ['crosin', 'crocin'], ['amoxicillin', 'amoxycillin'], ['azitromicin', 'azithromycin'], ['augmentine', 'augmentin'], ['combiflame', 'combiflam'], ['citrizine', 'cetirizine'], ['dollo', 'dolo'], ['parasit', 'paracetamol']]) {
    assert.equal(closest(typed, known)[0], right, typed);
  }
  for (const typed of ['zzzzzz', 'insulin', 'abc', '650']) assert.deepEqual(closest(typed, known), [], typed);
  assert.equal(sound('Crosin'.toLowerCase()), sound('crocin'));
});

test('exact names come before partial ones', () => {
  const order = ['Dolo 650', 'Dolo 650 Plus', 'Extra Dolo 650'].map((name) => relevance(['dolo', '650'], { name, composition: '' }));
  assert.deepEqual(order, [...order].sort((a, b) => b - a));
  assert.equal(new Set(order).size, 3);
  assert.ok(relevance(['paracetamol'], { name: 'Dolo 650', composition: 'Paracetamol 650 mg' }) < order[2]);
});
