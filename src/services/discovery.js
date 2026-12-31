import { config } from '../config.js';
import { addDays, todayIn } from '../lib/dates.js';
import { closest, isNumber, productKey, readQuery, relevance, searchTerms } from '../lib/names.js';
import { Medicine, User } from '../models/index.js';

const PAGE_SIZE = 20;
// Nobody needs more to find a medicine, and it keeps whole inventories from being copied.
export const MAX_PAGES = 10;
const MAX_ROWS = 5000;
// Medicines that ran out longer ago than this are no longer something the store sells.
const RECENT_DAYS = 90;
const WORDS_KEPT_MS = config.isTest ? 0 : 60_000;

const VISIBLE = { 'store.visible': true, status: 'active' };

/** Read from the database on every search, so a store that turns visibility off is gone at once. */
async function visibleStores(near) {
  const stores = new Map((await User.find(VISIBLE).select('store').lean()).map(({ _id, store }) => [String(_id), { id: _id, ...store, distance: null }]));
  if (near && stores.size) {
    const measured = await User.aggregate([
      { $geoNear: { near: { type: 'Point', coordinates: [near.lng, near.lat] }, key: 'store.location', distanceField: 'distance', query: VISIBLE, spherical: true } },
      { $project: { distance: 1 } },
    ]);
    for (const { _id, distance } of measured) {
      const store = stores.get(String(_id));
      if (store) store.distance = Math.round(distance / 100) / 10;
    }
  }
  return stores;
}

const startsWith = (word) => new RegExp(`^${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

/** needs: one entry per word asked for, each a list of accepted words. */
function stockFilter(ids, needs, { typing = false } = {}) {
  const today = todayIn();
  return {
    user: { $in: ids },
    $or: [
      { status: 'active', expiryDate: { $gte: addDays(today, -RECENT_DAYS) } },
      { status: 'finished', updatedAt: { $gte: new Date(Date.now() - RECENT_DAYS * 86_400_000) } },
    ],
    // A strength must match in full, otherwise 50 would also find 500.
    $and: needs.map((options) => ({ searchTerms: { $in: options.map((word) => (/\d$/.test(word) && !typing ? word : startsWith(word))) } })),
  };
}

let vocabulary = { at: 0, words: [] };
/** Every word on visible shelves. Only used to correct spelling, never to answer a search. */
async function knownWords(ids) {
  if (Date.now() - vocabulary.at >= WORDS_KEPT_MS) {
    const all = await Medicine.distinct('searchTerms', { user: { $in: ids }, status: 'active' });
    vocabulary = { at: Date.now(), words: all.filter((word) => !isNumber(word) && word.length > 3) };
  }
  return vocabulary.words;
}

/** Tries what was typed, then the closest spelling, then other strengths. Stops at the first that finds something. */
async function match(ids, asked, options = {}) {
  const attempt = async (needs) => (needs.length && (await Medicine.exists(stockFilter(ids, needs, options))) ? needs : null);
  const plain = asked.map((word) => [word]);
  if (await attempt(plain)) return { needs: plain };

  const known = await knownWords(ids);
  const joined = asked.join('');
  if (asked.length > 1 && (await attempt([[joined]]))) return { needs: [[joined]] };

  const fixed = asked.map((word) => {
    if (isNumber(word) || known.some((other) => other.startsWith(word))) return [word];
    const near = closest(word, known);
    return near.length ? near : [word];
  });
  const corrected = fixed.some(([first], i) => first !== asked[i]) ? fixed.map(([first]) => first).join(' ') : undefined;
  if (corrected && (await attempt(fixed))) return { needs: fixed, corrected };

  const anyStrength = fixed.filter(([word]) => !isNumber(word));
  if (anyStrength.length < fixed.length && readQuery(anyStrength.map(([word]) => word).join(' ')).usable && (await attempt(anyStrength))) {
    return { needs: anyStrength, corrected: corrected && anyStrength.map(([word]) => word).join(' '), otherStrengths: true };
  }
  return null;
}

/** Medicine names to offer while someone types. */
export async function suggest(text) {
  const { all, usable } = readQuery(text);
  if (!usable) return [];
  const ids = [...(await visibleStores()).values()].map((store) => store.id);
  const matched = await match(ids, all, { typing: true });
  if (!matched) return [];
  const names = await Medicine.aggregate([
    { $match: stockFilter(ids, matched.needs, { typing: true }) },
    { $group: { _id: { name: '$name', composition: '$composition', form: '$form' }, count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
    { $limit: 300 },
  ]);
  const wanted = matched.needs.map(([word]) => word);
  const products = new Map();
  for (const { _id, count } of names) {
    const key = productKey(_id);
    const product = products.get(key);
    if (product) product.count += count;
    else products.set(key, { name: _id.name, composition: _id.composition, count, score: relevance(wanted, _id) });
  }
  return [...products.values()]
    .sort((a, b) => b.score - a.score || b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 8)
    .map(({ name, composition }) => ({ name, composition }));
}

const last = (value) => value ?? Infinity;
const compare = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
const nearer = (a, b) => compare(last(a.distance), last(b.distance));
const cheaper = (a, b) => compare(last(a.price), last(b.price));
const closer = (a, b) => b.score - a.score;
const ORDER = {
  relevance: [closer, nearer, cheaper],
  nearest: [nearer, closer, cheaper],
  price: [cheaper, nearer, closer],
};

/** The only place that decides what the public sees of a store and its stock. */
const publicRow = ({ medicine, price, available, store, distance }) => ({
  name: medicine.name,
  composition: medicine.composition,
  form: medicine.form,
  manufacturer: medicine.manufacturer,
  price,
  available,
  distanceKm: distance,
  approximate: distance !== null && store.locatedBy === 'area',
  store: {
    name: store.name,
    address: store.address,
    city: store.city,
    pincode: store.pincode,
    phone: store.phone,
  },
});

export async function searchStores({ q, near, radius, sort, page }) {
  const empty = { results: [], total: 0, page, hasMore: false, elsewhere: null };
  const { all } = readQuery(q);
  const stores = await visibleStores(near);
  const ids = [...stores.values()].map((store) => store.id);
  const matched = ids.length ? await match(ids, all) : null;
  if (!matched) return empty;

  const stock = await Medicine.find(stockFilter(ids, matched.needs))
    .select('user name composition form manufacturer expiryDate quantity mrp status')
    .sort({ status: 1, _id: 1 }).limit(MAX_ROWS).lean();

  const today = todayIn();
  const wanted = matched.needs.map(([word]) => word);
  const rows = new Map();
  for (const medicine of stock) {
    const key = `${medicine.user}|${productKey(medicine)}`;
    const store = stores.get(String(medicine.user));
    const row = rows.get(key) ?? { medicine, store, distance: store.distance, price: null, available: false, score: 0 };
    const inStock = medicine.status === 'active' && medicine.quantity > 0 && medicine.expiryDate >= today;
    if (inStock) {
      if (!row.available) row.medicine = medicine;
      row.available = true;
      if (medicine.mrp > 0) row.price = Math.min(last(row.price), medicine.mrp);
    }
    row.score = Math.max(row.score, relevance(wanted, medicine));
    rows.set(key, row);
  }

  const found = [...rows.values()];
  const inside = near && radius ? found.filter((row) => row.distance !== null && row.distance <= radius) : found;
  const outside = near && radius ? found.filter((row) => !inside.includes(row)) : [];
  const steps = [(a, b) => b.available - a.available, ...ORDER[sort], (a, b) => compare(a.store.name, b.store.name), (a, b) => compare(a.medicine.name, b.medicine.name)];
  inside.sort((a, b) => steps.reduce((result, step) => result || step(a, b), 0));

  const shown = inside.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const storeCount = new Set(outside.map((row) => row.store)).size;
  return {
    results: shown.map(publicRow),
    total: inside.length,
    page,
    hasMore: page < MAX_PAGES && inside.length > page * PAGE_SIZE,
    corrected: matched.corrected,
    otherStrengths: matched.otherStrengths,
    elsewhere: storeCount ? { stores: storeCount, nearestKm: outside.reduce((best, row) => (row.distance === null ? best : Math.min(last(best), row.distance)), null) } : null,
  };
}

/** Medicines saved before search existed get their search words. Safe to run again. */
export async function indexOldMedicines() {
  let batch = [];
  let count = 0;
  const flush = async () => {
    if (batch.length) await Medicine.bulkWrite(batch, { ordered: false, timestamps: false });
    count += batch.length;
    batch = [];
  };
  for await (const { _id, name, composition, form } of Medicine.find({ searchTerms: { $exists: false } }).select('name composition form').lean().cursor()) {
    // The name is part of the filter, so an edit made meanwhile is not overwritten.
    batch.push({ updateOne: { filter: { _id, name, searchTerms: { $exists: false } }, update: { $set: { searchTerms: searchTerms({ name, composition, form }) } } } });
    if (batch.length === 500) await flush();
  }
  await flush();
  return count;
}
