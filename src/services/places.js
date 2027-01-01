import { config } from '../config.js';
import { ApiError } from '../lib/errors.js';

// OpenStreetMap's Nominatim, or any server with the same API (GEOCODER_URL). The public one allows one request a second,
// asks for answers to be kept, and does not allow search-as-you-type, so places are looked up only when asked for.
const GAP_MS = config.isTest ? 0 : 1100;
const MAX_WAITING = 8;
const MAX_KEPT = 500;
const kept = new Map(); // In memory only: what people look up is never written to the database.
let line = Promise.resolve();
let waiting = 0;

const unavailable = () => new ApiError(503, 'Place search is not responding. Try again in a moment.', 'places_down');

async function ask(params, { path = 'search', keep = true } = {}) {
  const query = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', 'accept-language': 'en', ...(path === 'search' && { countrycodes: 'in', limit: '5' }), ...params }).toString();
  if (kept.has(query)) return kept.get(query);
  if (waiting >= MAX_WAITING) throw unavailable();
  waiting += 1;
  const turn = line.then(async () => {
    const res = await fetch(`${config.geocoderUrl}/${path}?${query}`, {
      headers: { 'user-agent': config.geocoderAgent },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    return res.json();
  });
  line = turn.catch(() => {}).then(() => new Promise((resolve) => { setTimeout(resolve, GAP_MS); }));
  try {
    const found = await turn;
    if (keep) {
      if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value);
      kept.set(query, found);
    }
    return found;
  } catch (error) {
    console.error('Place search failed:', error.message);
    throw unavailable();
  } finally {
    waiting -= 1;
  }
}

const PINCODE = /^[1-9]\d{5}$/;
const point = (place) => ({ lat: Number(place.lat), lng: Number(place.lon) });

function label({ address = {}, name, display_name: full = '' }) {
  const area = name || address.neighbourhood || address.suburb || address.village || address.town;
  const city = cityOf(address);
  const parts = [...new Set([area, address.suburb, city, address.state].filter(Boolean))];
  return (parts.length ? parts : full.split(',')).slice(0, 4).join(', ');
}

const cityOf = (address) => address.city || address.town || address.village || address.county || address.state_district || '';

const areasOf = (address) => [address.neighbourhood, address.residential, address.quarter, address.suburb, address.hamlet, address.village].filter(Boolean);
const pincodeOf = (address) => {
  const postcode = address.postcode?.replace(/\s/g, '') ?? '';
  return PINCODE.test(postcode) ? postcode : '';
};

/** The written address of a point, or null outside India or where the map has no name for it. */
export async function addressAt({ lat, lng }) {
  const at = (zoom) => ask({ lat, lon: lng, zoom }, { path: 'reverse', keep: false });
  const { address } = await at(18);
  if (address?.country_code !== 'in') return null;
  // Many Indian streets have no name on the map, and then the exact answer is only a city. The wider one names the locality.
  const wider = (!areasOf(address).length || !pincodeOf(address)) && (await at(14).catch(() => null))?.address;
  const around = wider?.country_code === 'in' ? wider : {};
  const street = [address.house_number, address.road].filter(Boolean).join(' ');
  const areas = areasOf(address).length ? areasOf(address) : areasOf(around);
  return {
    address: [...new Set([street, ...areas].filter(Boolean))].join(', ').slice(0, 200),
    city: (cityOf(address) || cityOf(around)).slice(0, 60),
    pincode: pincodeOf(address) || pincodeOf(around),
  };
}

/** Cities, areas and pincodes that match what a person typed. */
export async function findPlaces(text) {
  const typed = text.replace(/\s+/g, ' ').trim();
  const pin = typed.replace(/\s/g, '');
  const found = await ask(PINCODE.test(pin) ? { postalcode: pin } : { q: typed });
  const places = [];
  for (const match of found) {
    const place = { label: label(match), ...point(match) };
    // A metro station and the area it is named after are the same place here: 0.03 degrees is about 3 km.
    const same = places.some((other) => other.label === place.label || (Math.abs(other.lat - place.lat) < 0.03 && Math.abs(other.lng - place.lng) < 0.03));
    if (!same) places.push(place);
  }
  return places;
}

/** Finds a store on the map: its address, else its locality, else the middle of its pincode. Null when nothing fits. */
export async function locateStore({ address, city, pincode }) {
  const parts = address.split(',').map((part) => part.trim()).filter(Boolean);
  const tries = [
    { params: { q: [...parts, city, pincode].join(', ') }, from: 'address' },
    parts.length > 1 && { params: { q: `${parts.at(-1)}, ${city}` }, from: 'area' },
    { params: { postalcode: pincode }, from: 'area' },
  ];
  for (const { params, from } of tries.filter(Boolean)) {
    const match = (await ask(params)).find((place) => {
      // A same-named street in another district is worse than an approximate place.
      const postcode = place.address?.postcode?.replace(/\s/g, '');
      if (postcode) return postcode.slice(0, 3) === pincode.slice(0, 3);
      return place.display_name.toLowerCase().includes(city.toLowerCase());
    });
    if (match) return { ...point(match), from };
  }
  return null;
}
