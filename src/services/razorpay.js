// Payments use Razorpay Payment Links: the user pays on Razorpay's own page and comes back. Razorpay's pop-up checkout cannot
// load on this site, because the photo reader needs the Cross-Origin-Embedder-Policy header, which blocks it.
const API = 'https://api.razorpay.com/v1';

export async function razorpay({ secret, settings }, path, body) {
  const res = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Basic ${Buffer.from(`${settings.keyId}:${secret}`).toString('base64')}`, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error?.description || `Razorpay returned status ${res.status}.`), { status: res.status });
  return data;
}
