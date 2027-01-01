import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dates, models, providers, start } from './helpers.js';
import { indexOldMedicines } from '../src/services/discovery.js';

let site;
let anyone;
before(async () => { site = await start(); anyone = site.client(); });
after(() => site.stop());

const inDays = (n) => dates.addDays(dates.todayIn(), n);
const lajpat = { visible: true, name: 'Sharma Medical', address: 'Shop 4, Lajpat Nagar', city: 'Delhi', pincode: '110024' };
const add = (call, name, change = {}) => call('POST', '/medicines', { name, expiryDate: inDays(200), quantity: 10, ...change }).then((res) => res.body.medicine);
const search = (q, change = {}) => anyone('POST', '/discover/search', { q, ...change }).then((res) => res.body);
const names = (body) => body.results.map((row) => `${row.store.name}: ${row.name}`);

test('nothing is public until the owner turns it on, and turning it off is immediate', async () => {
  const { call } = await site.signUp('one@example.com');
  const medicine = await add(call, 'Zentel 400', { batchNo: 'SECRET-B', supplier: 'SECRET-S', location: 'SECRET-L', notes: 'SECRET-N', manufacturer: 'GSK', mrp: 42.5 });
  assert.equal('searchTerms' in medicine, false);
  assert.equal((await call('GET', '/store')).body.store.visible, false);
  assert.equal((await search('zentel')).total, 0);
  assert.deepEqual((await anyone('GET', '/discover/suggest?q=zen')).body.suggestions, []);

  const incomplete = await call('PUT', '/store', { visible: true, name: 'Sharma Medical' });
  assert.equal(incomplete.status, 400);
  assert.deepEqual(incomplete.body.missing, ['address', 'city', 'pincode']);
  assert.match(incomplete.body.error, /address, city and pincode/);
  assert.equal((await call('PUT', '/store', { ...lajpat, name: '  ' })).body.field, 'name');
  assert.equal((await call('PUT', '/store', { ...lajpat, pincode: '12' })).body.field, 'pincode');
  assert.equal((await call('PUT', '/store', { ...lajpat, phone: 'call me' })).body.field, 'phone');
  assert.equal((await search('zentel')).total, 0);

  const saved = await call('PUT', '/store', lajpat);
  assert.deepEqual([saved.status, saved.body.store.visible, saved.body.store.locatedBy], [200, true, 'address']);
  assert.equal('location' in saved.body.store, false);
  const res = await anyone('POST', '/discover/search', { q: 'zentel' });
  const [row] = res.body.results;
  assert.deepEqual(row, {
    name: 'Zentel 400', composition: '', form: 'other', manufacturer: 'GSK', price: 42.5, available: true, distanceKm: null, approximate: false,
    store: { name: 'Sharma Medical', address: 'Shop 4, Lajpat Nagar', city: 'Delhi', pincode: '110024', phone: '' },
  });
  assert.doesNotMatch(JSON.stringify(res.body), /SECRET|one@example|Asha|77\.24/);
  await call('PUT', '/store', { ...lajpat, phone: '+91 98100 00000' });
  assert.equal((await search('zentel')).results[0].store.phone, '+91 98100 00000');

  assert.equal((await call('POST', '/store/hide')).body.store.name, 'Sharma Medical', 'the details are kept');
  assert.equal((await search('zentel')).total, 0);
  assert.deepEqual((await anyone('GET', '/discover/suggest?q=zentel')).body.suggestions, []);

  await call('PUT', '/store', lajpat);
  await models.User.updateOne({ email: 'one@example.com' }, { status: 'suspended' });
  assert.equal((await search('zentel')).total, 0, 'suspended stores are hidden');
  assert.equal((await anyone('PUT', '/store', lajpat)).status, 401);
});

test('stock changes show at once, and only sellable stock counts', async () => {
  const { call } = await site.signUp('two@example.com');
  await call('PUT', '/store', { ...lajpat, name: 'Two' });
  const first = await add(call, 'Dolo 650', { mrp: 30 });
  await add(call, 'DOLO-650 Tablet', { mrp: 28, form: 'tablet' });
  let body = await search('dolo 650');
  assert.deepEqual([body.total, body.results[0].price, body.results[0].available], [1, 28, true], 'two batches, one result');

  await add(call, 'Ecosprin 75', { expiryDate: inDays(-2) });
  assert.equal((await search('ecosprin')).results[0].available, false, 'expired stock is not available');

  const { call: other } = await site.signUp('three@example.com');
  await other('PUT', '/store', { ...lajpat, name: 'Three' });
  const only = await add(other, 'Dolo 650', { mrp: 25, quantity: 2 });
  assert.deepEqual((await search('dolo', { sort: 'price' })).results.map((row) => [row.store.name, row.price]), [['Three', 25], ['Two', 28]]);
  await other('POST', `/medicines/${only.id}/use`, { quantity: 2 });
  body = await search('dolo', { sort: 'price' });
  assert.deepEqual(body.results.map((row) => [row.store.name, row.available, row.price]), [['Two', true, 28], ['Three', false, null]], 'out of stock goes last');
  await models.Medicine.updateOne({ _id: only.id }, { $set: { updatedAt: new Date(Date.now() - 100 * 86_400_000) } }, { timestamps: false });
  assert.equal((await search('dolo')).total, 1, 'not listed long after it ran out');

  await call('PUT', `/medicines/${first.id}`, { name: 'Calpol 500', expiryDate: inDays(200), quantity: 3 });
  assert.equal((await search('calpol')).total, 1, 'a renamed medicine is found by its new name');
  assert.deepEqual((await search('calpol 50')).otherStrengths, true, '50 is not 500');
});

test('spelling, ingredients, strengths and suggestions', async () => {
  const { call } = await site.signUp('four@example.com');
  await call('PUT', '/store', { ...lajpat, name: 'Four' });
  await add(call, 'Moxikind-CV 625', { composition: 'Amoxycillin 500 mg + Clavulanic Acid 125 mg' });
  await add(call, 'Amoxycillin 250', { form: 'capsule' });
  await add(call, 'Combiflam');
  const amoxy = await search('amoxicillin');
  assert.equal(amoxy.corrected, 'amoxycillin');
  assert.deepEqual(names(amoxy), ['Four: Amoxycillin 250', 'Four: Moxikind-CV 625'], 'the name before the ingredient');
  assert.deepEqual(names(await search('combi flam')), ['Four: Combiflam']);
  assert.equal((await search('amoxicillin 900')).otherStrengths, true);
  const { suggestions } = (await anyone('GET', '/discover/suggest?q=amox')).body;
  assert.equal(suggestions[0].name, 'Amoxycillin 250');
  assert.deepEqual(Object.keys(suggestions[0]), ['name', 'composition']);
  assert.equal((await anyone('GET', '/discover/suggest?q=comib')).body.suggestions[0]?.name, 'Combiflam');
  for (const q of ['500', 'syrup', '']) assert.equal((await anyone('POST', '/discover/search', { q })).status, 400, q);
  assert.equal((await anyone('POST', '/discover/search', { q: { $ne: null } })).status, 400);
  assert.equal((await search('.*')).code, 'too_short');
  assert.equal((await search('nosuchmedicine')).total, 0);
});

test('near me, near a place, and nothing nearby', async () => {
  for (const [email, name, address, pincode, city] of [['s@example.com', 'Saket Store', 'M Block, Saket', '110017', 'Delhi'], ['l@example.com', 'Lajpat Store', 'Shop 1, Lajpat Nagar', '110024', 'Delhi'], ['m@example.com', 'Mumbai Store', 'SV Road, Andheri', '400053', 'Mumbai']]) {
    const { call } = await site.signUp(email);
    await call('PUT', '/store', { visible: true, name, address, pincode, city });
    await add(call, 'Thyronorm 50', { mrp: name === 'Lajpat Store' ? 200 : 150 });
  }
  const { places } = (await anyone('POST', '/discover/places', { q: 'Lajpat Nagar' })).body;
  assert.equal(places[0].label, 'Lajpat Nagar, Delhi');
  const here = { lat: places[0].lat, lng: places[0].lng };

  assert.equal((await search('thyronorm')).total, 3, 'location is optional');
  const near = await search('thyronorm', { ...here, radius: 10, sort: 'nearest' });
  assert.deepEqual(near.results.map((row) => [row.store.name, row.distanceKm]), [['Lajpat Store', 0], ['Saket Store', 5.8]]);
  assert.deepEqual(near.elsewhere.stores, 1);
  assert.equal((await search('thyronorm', { ...here, radius: 5 })).total, 1);
  assert.equal((await search('thyronorm', { ...here, radius: 10, sort: 'price' })).results[0].store.name, 'Saket Store');
  assert.equal((await search('thyronorm', { ...here, radius: null, sort: 'nearest' })).results.at(-1).store.name, 'Mumbai Store');

  const jaipur = await search('thyronorm', { lat: 26.91, lng: 75.79, radius: 25 });
  assert.equal(jaipur.total, 0);
  assert.equal(jaipur.elsewhere.stores, 3);
  assert.ok(jaipur.elsewhere.nearestKm > 200);
  assert.equal((await anyone('POST', '/discover/search', { q: 'thyronorm', sort: 'nearest' })).status, 400);
  assert.equal((await anyone('POST', '/discover/search', { q: 'thyronorm', lat: 99, lng: 0 })).status, 400);
});

test('a store without a map position is still found, and the owner can set it', async () => {
  const { call } = await site.signUp('p@example.com');
  providers.next.placesFail = true;
  const saved = await call('PUT', '/store', { ...lajpat, name: 'Pin Store', address: 'Lane 9, Saket', pincode: '110017' });
  assert.deepEqual([saved.status, saved.body.store.visible, saved.body.store.locatedBy], [200, true, '']);
  assert.equal((await anyone('POST', '/discover/places', { q: 'nowhere at all' })).body.code, 'places_down');
  providers.next.placesFail = false;
  await add(call, 'Wikoryl');
  assert.equal((await search('wikoryl')).total, 1);
  assert.deepEqual((await search('wikoryl', { lat: 28.52, lng: 77.2, radius: 5 })).elsewhere, { stores: 1, nearestKm: null });

  const pinned = await call('PUT', '/store', { ...saved.body.store, pin: { lat: 28.52, lng: 77.2 } });
  assert.equal(pinned.body.store.locatedBy, 'pin');
  assert.equal((await call('PUT', '/store', pinned.body.store)).body.store.locatedBy, 'pin', 'kept when the address is unchanged');
  assert.equal((await search('wikoryl', { lat: 28.52, lng: 77.2, radius: 5 })).results[0].distanceKm, 0);
  const moved = await call('PUT', '/store', { ...pinned.body.store, address: 'Unknown Road', city: 'Nowhere', pincode: '999999' });
  assert.equal(moved.body.store.locatedBy, '', 'the old position is dropped after a move');
  assert.equal((await search('wikoryl', { lat: 28.52, lng: 77.2, radius: 5 })).total, 0);
});

test('pages, and medicines saved before search existed', async () => {
  const { call, user } = await site.signUp('many@example.com');
  await call('PUT', '/store', { ...lajpat, name: 'Many' });
  const before = new Date('2026-01-01');
  await models.Medicine.collection.insertMany(Array.from({ length: 45 }, (_, i) => ({ user: new models.User({ _id: user.id })._id, name: `Glycomet ${i + 1}`, composition: '', form: 'tablet', manufacturer: '', expiryDate: inDays(90), quantity: 1, mrp: null, status: 'active', updatedAt: before })));
  assert.equal((await search('glycomet')).total, 0);
  assert.equal(await indexOldMedicines(), 45);
  assert.equal(await indexOldMedicines(), 0);
  assert.equal((await models.Medicine.findOne({ name: 'Glycomet 1' })).updatedAt.getTime(), before.getTime());
  const pages = await Promise.all([1, 2, 3].map((page) => search('glycomet', { page })));
  assert.deepEqual(pages.map((page) => [page.results.length, page.hasMore]), [[20, true], [20, true], [5, false]]);
  assert.equal(new Set(pages.flatMap(names)).size, 45);
  const plan = await models.Medicine.find({ user: user.id, searchTerms: /^glyco/ }).explain('queryPlanner');
  assert.match(JSON.stringify(plan.queryPlanner.winningPlan), /IXSCAN/);
});

test('standing at the store fills in the address and sets the position', async () => {
  const { call } = await site.signUp('here@example.com');
  const spot = { lat: 28.5245, lng: 77.2066 };
  assert.equal((await anyone('POST', '/store/address', spot)).status, 401);
  assert.equal((await call('POST', '/store/address', { lat: 'x' })).status, 400);
  assert.equal((await call('POST', '/store/address', { lat: 0, lng: 0 })).body.place, null);
  const { place } = (await call('POST', '/store/address', spot)).body;
  assert.deepEqual(place, { address: '4 Ring Road, Saket', city: 'Delhi', pincode: '110017' });
  const unnamed = (await call('POST', '/store/address', { lat: 26.43, lng: 80.33 })).body.place;
  assert.deepEqual(unnamed, { address: 'Kidwai Nagar', city: 'Kanpur', pincode: '208011' }, 'an unnamed street still gives the locality');
  assert.equal((await call('GET', '/store')).body.store.address, '', 'looking up saves nothing');

  const saved = await call('PUT', '/store', { visible: false, name: '', ...place, pin: spot });
  assert.deepEqual([saved.status, saved.body.store.locatedBy, saved.body.store.address], [200, 'pin', place.address]);
  const edited = await call('PUT', '/store', { ...saved.body.store, address: `Shop 9, ${place.address}` });
  assert.equal(edited.body.store.locatedBy, 'pin', 'a shop number does not lose the position');
});
