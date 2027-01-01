// Stands in for Gemini, Brevo, Meta and OpenStreetMap so tests never call, or pay for, the real services.
const realFetch = globalThis.fetch;
export const calls = { gemini: [], brevo: [], places: [], whatsapp: [] };
export const next = { gemini: [], brevoFails: false, placesFail: false, razorpayFails: false };
export const links = new Map();

export const sampleReading = {
  is_medicine: true, name: 'Augmentin 625 Duo', composition: 'Amoxycillin 500 mg + Clavulanic Acid 125 mg', form: 'tablet',
  manufacturer: 'GlaxoSmithKline', batch_no: 'AB1234', manufacture_date: '2026-02', expiry_date: '2027-08',
  expiry_confidence: 0.96, expiry_photo: 0, expiry_box: [700, 550, 800, 950], mrp: 223.5,
};

const PLACES = [
  { name: 'Lajpat Nagar', match: /lajpat|110024/i, lat: '28.5660', lon: '77.2433', address: { suburb: 'Lajpat Nagar', city: 'Delhi', state: 'Delhi', postcode: '110024' } },
  { name: 'Saket', match: /saket|110017/i, lat: '28.5245', lon: '77.2066', address: { suburb: 'Saket', city: 'Delhi', state: 'Delhi', postcode: '110017' } },
  // Like many Indian streets, this one has no name on the map, so only a wider look gives the locality.
  { name: 'Kidwai Nagar', unnamedStreet: true, match: /kidwai|208011/i, lat: '26.4300', lon: '80.3300', address: { suburb: 'Kidwai Nagar', city: 'Kanpur', state: 'Uttar Pradesh', postcode: '208011' } },
  { name: 'Andheri', match: /andheri|400053/i, lat: '19.1197', lon: '72.8464', address: { suburb: 'Andheri', city: 'Mumbai', state: 'Maharashtra', postcode: '400053' } },
];

globalThis.fetch = async (url, options = {}) => {
  const { hostname } = new URL(url);
  if (hostname === 'generativelanguage.googleapis.com') {
    if (options.method !== 'POST') {
      return Response.json({ models: ['gemini-3.5-flash-lite', 'gemini-9-flash', 'gemini-9-flash-tts', 'text-embedding-9'].map((id) => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: ['generateContent'] })) });
    }
    calls.gemini.push(JSON.parse(options.body));
    const reading = next.gemini.shift() ?? sampleReading;
    if (reading instanceof Error) return Response.json({ error: { message: reading.message } }, { status: 500 });
    return Response.json({
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(reading) }] }],
      usage: { total_input_tokens: 1800, total_output_tokens: 250, total_thought_tokens: 0 },
    });
  }
  if (hostname === 'api.brevo.com') {
    if (options.method === 'POST') {
      if (next.brevoFails) return Response.json({}, { status: 500 });
      calls.brevo.push(JSON.parse(options.body));
    }
    return Response.json({ messageId: 'test' });
  }
  if (hostname === 'nominatim.openstreetmap.org') {
    if (next.placesFail) return Response.json({}, { status: 503 });
    const asked = new URL(url).searchParams;
    calls.places.push(asked);
    if (url.includes('/reverse')) {
      const place = PLACES.find(({ lat, lon }) => Math.abs(lat - asked.get('lat')) < 0.01 && Math.abs(lon - asked.get('lon')) < 0.01);
      if (place?.unnamedStreet) {
        const { suburb, ...rest } = place.address;
        return Response.json({ address: { country_code: 'in', ...rest, ...(asked.get('zoom') === '14' && { suburb }) } });
      }
      return Response.json(place ? { address: { house_number: '4', road: 'Ring Road', country_code: 'in', ...place.address } } : { error: 'Unable to geocode' });
    }
    return Response.json(PLACES.filter(({ match }) => match.test(asked.get('q') ?? asked.get('postalcode'))).map(({ match, ...place }) => ({ ...place, display_name: `${place.name}, ${place.address.city}, India` })));
  }
  if (hostname === 'api.razorpay.com') {
    if (options.headers.authorization !== `Basic ${Buffer.from('rzp_test_abcdef123:rzp-secret-1234').toString('base64')}`) return Response.json({ error: { description: 'Authentication failed' } }, { status: 401 });
    if (next.razorpayFails) return Response.json({ error: { description: 'Server error' } }, { status: 500 });
    const [, , , id, action] = new URL(url).pathname.split('/');
    if (!id && options.method === 'POST') {
      const body = JSON.parse(options.body);
      if (body.amount < 100 || body.expire_by < Date.now() / 1000 + 900) return Response.json({ error: { description: 'Bad request' } }, { status: 400 });
      const link = { ...body, id: `plink_${links.size + 1}`, status: 'created', amount_paid: 0, payments: null, short_url: `https://rzp.io/i/${links.size + 1}` };
      links.set(link.id, link);
      return Response.json(link);
    }
    if (!id) return Response.json({ payment_links: [] });
    const link = links.get(id);
    if (action === 'cancel') {
      if (link.status !== 'created') return Response.json({ error: { description: 'Cannot be cancelled' } }, { status: 400 });
      link.status = 'cancelled';
    }
    return Response.json(link);
  }
  if (hostname === 'graph.facebook.com' && options.method === 'POST') calls.whatsapp.push(JSON.parse(options.body));
  if (hostname === 'graph.facebook.com') return Response.json({ id: '1' });
  return realFetch(url, options);
};
