import { Router } from 'express';
import { z } from 'zod';
import { badRequest } from '../lib/errors.js';
import { readQuery } from '../lib/names.js';
import { limit, parse } from '../middleware/index.js';
import { MAX_PAGES, searchStores, suggest } from '../services/discovery.js';
import { findPlaces } from '../services/places.js';

/** Public: no account needed. Only stores that turned visibility on are ever read here. */
export const discoverRoutes = Router();

const busy = { message: { error: 'That is a lot of searches. Wait a minute and try again.' } };
const query = z.string({ error: 'Type a medicine name.' }).trim().min(1, 'Type a medicine name.').max(80, 'Use 80 characters or fewer.');

discoverRoutes.get('/suggest', limit(150, 1, busy), async (req, res) => {
  const { q } = parse(z.object({ q: query }), req.query);
  res.json({ suggestions: await suggest(q) });
});

// POST keeps the visitor's location out of addresses, browser history and server logs. It is used for this answer only.
discoverRoutes.post('/search', limit(60, 1, busy), async (req, res) => {
  const { q, lat, lng, radius, sort, page } = parse(
    z.object({
      q: query,
      lat: z.number().min(-90).max(90).optional(),
      lng: z.number().min(-180).max(180).optional(),
      radius: z.number().min(1).max(100).nullable().default(10),
      sort: z.enum(['relevance', 'nearest', 'price']).default('relevance'),
      page: z.number().int().min(1).max(MAX_PAGES).default(1),
    }),
    req.body,
  );
  if (!readQuery(q).usable) throw Object.assign(badRequest('Type at least 3 letters of the medicine name.', 'too_short'), { field: 'q' });
  const near = lat !== undefined && lng !== undefined ? { lat, lng } : null;
  if (sort === 'nearest' && !near) throw badRequest('Choose a place first to sort by distance.');
  res.json(await searchStores({ q, near, radius, sort, page }));
});

discoverRoutes.post('/places', limit(15, 1, busy), async (req, res) => {
  const { q } = parse(z.object({ q: z.string({ error: 'Type a city, area or pincode.' }).trim().min(3, 'Type a city, area or pincode.').max(120) }), req.body);
  res.json({ places: await findPlaces(q) });
});
