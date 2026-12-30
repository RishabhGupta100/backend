// Stands in for Gemini, Brevo and Meta so tests never call, or pay for, the real services.
const realFetch = globalThis.fetch;
export const calls = { gemini: [], brevo: [] };
export const next = { gemini: [], brevoFails: false };

export const sampleReading = {
  is_medicine: true, name: 'Augmentin 625 Duo', composition: 'Amoxycillin 500 mg + Clavulanic Acid 125 mg', form: 'tablet',
  manufacturer: 'GlaxoSmithKline', batch_no: 'AB1234', manufacture_date: '2026-02', expiry_date: '2027-08',
  expiry_confidence: 0.96, expiry_photo: 0, expiry_box: [700, 550, 800, 950], mrp: 223.5,
};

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
  if (hostname === 'graph.facebook.com') return Response.json({ id: '1' });
  return realFetch(url, options);
};
