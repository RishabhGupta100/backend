// Stands in for Gemini, Brevo, Meta and OpenStreetMap so tests never call, or pay for, the real services.
const realFetch = globalThis.fetch;
export const calls = { gemini: [], brevo: [], places: [] };
export const next = { gemini: [], brevoFails: false, placesFail: false };

export const sampleReading = {
  is_medicine: true, name: 'Augmentin 625 Duo', composition: 'Amoxycillin 500 mg + Clavulanic Acid 125 mg', form: 'tablet',
  manufacturer: 'GlaxoSmithKline', batch_no: 'AB1234', manufacture_date: '2026-02', expiry_date: '2027-08',
  expiry_confidence: 0.96, expiry_photo: 0, expiry_box: [700, 550, 800, 950], mrp: 223.5,
};

const PLACES = [
  { name: 'Lajpat Nagar', match: /lajpat|110024/i, lat: '28.5660', lon: '77.2433', address: { suburb: 'Lajpat Nagar', city: 'Delhi', state: 'Delhi', postcode: '110024' } },
  { name: 'Saket', match: /saket|110017/i, lat: '28.5245', lon: '77.2066', address: { suburb: 'Saket', city: 'Delhi', state: 'Delhi', postcode: '110017' } },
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
      return Response.json(place ? { address: { house_number: '4', road: 'Ring Road', country_code: 'in', ...place.address } } : { error: 'Unable to geocode' });
    }
    return Response.json(PLACES.filter(({ match }) => match.test(asked.get('q') ?? asked.get('postalcode'))).map(({ match, ...place }) => ({ ...place, display_name: `${place.name}, ${place.address.city}, India` })));
  }
  if (hostname === 'graph.facebook.com') return Response.json({ id: '1' });
  return realFetch(url, options);
};
