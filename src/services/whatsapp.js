import { loadIntegration } from './integrations.js';

export const GRAPH = 'https://graph.facebook.com/v23.0';

/** Keys plus template, or null while WhatsApp is off or not fully set up. */
export async function loadWhatsApp() {
  const loaded = await loadIntegration('whatsapp');
  return loaded?.settings.templateName ? loaded : null;
}

/** Digits with the country code, as Meta wants them. Ten digits alone are taken as Indian. Null when it cannot be a number. */
export function whatsappNumber(typed) {
  const digits = typed.replace(/[\s()-]/g, '').replace(/^(\+|00)/, '');
  if (/^0?[6-9]\d{9}$/.test(digits) && !typed.trim().startsWith('+')) return `91${digits.slice(-10)}`;
  return /^[1-9]\d{9,14}$/.test(digits) ? digits : null;
}

// Meta refuses line breaks, tabs and long runs of spaces inside a value.
const clean = (value, max) => String(value).replace(/\s+/g, ' ').trim().slice(0, max) || '-';
const date = (iso) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
const LISTED = 5;

/** One message for all that is due. The template has three values: name, how many, and which. */
export async function sendWhatsAppDigest(user, items) {
  const keys = await loadWhatsApp();
  if (!keys) return false;
  const expired = items.filter(({ daysLeft }) => daysLeft < 0).length;
  const soon = items.length - expired;
  const count = [soon && `${soon} medicine${soon === 1 ? '' : 's'} expiring soon`, expired && `${expired} expired`].filter(Boolean).join(', ');
  const names = items.slice(0, LISTED).map((item) => `${clean(item.name, 60)} (${date(item.expiryDate)})`).join(', ');
  const values = [clean(user.name, 60), count, items.length > LISTED ? `${names} and ${items.length - LISTED} more` : names];
  const res = await fetch(`${GRAPH}/${keys.settings.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${keys.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: user.whatsapp.number,
      type: 'template',
      template: {
        name: keys.settings.templateName,
        language: { code: keys.settings.templateLanguage },
        components: [{ type: 'body', parameters: values.map((text) => ({ type: 'text', text })) }],
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(`WhatsApp returned status ${res.status}${data.error?.message ? `: ${data.error.message}` : ''}`);
  }
  return true;
}
