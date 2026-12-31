import { Router } from 'express';
import { z } from 'zod';
import { badRequest } from '../lib/errors.js';
import { limit, parse } from '../middleware/index.js';
import { User } from '../models/index.js';
import { addressAt, locateStore } from '../services/places.js';

/** The owner's side of public search: what is shown, and whether anything is shown at all. */
export const storeRoutes = Router();

const text = (max) => z.string().trim().max(max, `Use ${max} characters or fewer.`).transform((value) => value.replace(/\s+/g, ' ')).default('');
const pinSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const detailsSchema = z.object({
  visible: z.boolean(),
  name: text(80),
  address: text(200),
  city: text(60),
  pincode: z.string().trim().regex(/^([1-9]\d{5})?$/, 'Enter a 6-digit pincode.').default(''),
  phone: z.string().trim().regex(/^(\+?[\d\s()-]{8,18})?$/, 'Enter a valid phone number.').default(''),
  /** Sent only when the owner says they are at the store. */
  pin: pinSchema.optional(),
});
const REQUIRED = { name: 'store name', address: 'address', city: 'city', pincode: 'pincode' };

const present = ({ visible, name, address, city, pincode, phone, locatedBy }) => ({ visible, name, address, city, pincode, phone, locatedBy });

storeRoutes.get('/', (req, res) => res.json({ store: present(req.user.store) }));

storeRoutes.put('/', limit(20, 5, { keyGenerator: (req) => String(req.user._id) }), async (req, res) => {
  const { pin, ...details } = parse(detailsSchema, req.body);
  const missing = Object.keys(REQUIRED).filter((key) => !details[key]);
  if (details.visible && missing.length) {
    const list = missing.map((key) => REQUIRED[key]).join(', ').replace(/, ([^,]*)$/, ' and $1');
    throw Object.assign(badRequest(`Add your ${list} so people can find you.`, 'store_incomplete', { missing }), { field: missing[0] });
  }

  const { store } = req.user;
  // A position taken at the store is better than any lookup, so adding a shop number to the address keeps it.
  const moved = (store.locatedBy === 'pin' ? ['city', 'pincode'] : ['address', 'city', 'pincode']).some((key) => details[key] !== store[key]);
  let place = store.location ? { lng: store.location.coordinates[0], lat: store.location.coordinates[1], from: store.locatedBy } : null;
  if (pin) place = { ...pin, from: 'pin' };
  else if (moved || !place) {
    // The old position is wrong now. If no new one is found the store still appears in search, only without a distance.
    place = details.address && details.city && details.pincode ? await locateStore(details).catch(() => null) : null;
  }

  const set = { ...details, locatedBy: place?.from ?? '' };
  if (place) set.location = { type: 'Point', coordinates: [place.lng, place.lat] };
  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: Object.fromEntries(Object.entries(set).map(([key, value]) => [`store.${key}`, value])), ...(!place && { $unset: { 'store.location': 1 } }) },
    { returnDocument: 'after', runValidators: true },
  );
  res.json({ store: present(user.store) });
});

/** The address where the owner is standing, to fill in the form. Nothing is saved here. */
storeRoutes.post('/address', limit(10, 5, { keyGenerator: (req) => String(req.user._id) }), async (req, res) => {
  res.json({ place: await addressAt(parse(pinSchema, req.body)) });
});

/** Turning visibility off needs nothing else, so it always works, and at once. */
storeRoutes.post('/hide', async (req, res) => {
  const user = await User.findByIdAndUpdate(req.user._id, { $set: { 'store.visible': false } }, { returnDocument: 'after' });
  res.json({ store: present(user.store) });
});
