import { Integration } from '../models/index.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';

const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/** Everything the admin panel needs to draw the form for a provider, and to check its key. */
export const PROVIDERS = {
  gemini: {
    name: 'Google Gemini',
    optional: true,
    purpose: 'Helps when MedShelf\'s own reader is unsure',
    secretLabel: 'API key',
    keyUrl: 'https://aistudio.google.com/api-keys',
    fields: [
      { key: 'model', label: 'Main model', default: 'gemini-3.5-flash-lite', pattern: /^[a-z0-9.-]{3,60}$/, help: 'Asked only when the built-in reader is unsure of the name or expiry date.' },
      { key: 'secondModel', label: 'Second opinion model', default: 'gemini-helium', optional: true, pattern: /^[a-z0-9.-]{3,60}$/, help: 'Re-reads a photo only when the expiry date is unclear. Costs more per scan. Leave empty to turn it off.' },
      { key: 'monthlyScanLimit', label: 'Gemini reads per user each month', type: 'number', default: 300, min: 1, max: 100000, help: 'Keeps the AI bill predictable.' },
    ],
    async check(secret, settings) {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.model)}`, {
        headers: { 'x-goog-api-key': secret },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return `Key works. ${settings.model} is available.`;
      if (res.status === 404) throw new Error(`Google does not recognise the model "${settings.model}".`);
      throw new Error(`Google rejected the key (status ${res.status}).`);
    },
  },
  brevo: {
    name: 'Brevo',
    purpose: 'Sends reminder, verification and password emails',
    secretLabel: 'API key',
    keyUrl: 'https://app.brevo.com/settings/keys/api',
    fields: [
      { key: 'senderEmail', label: 'Sender email', type: 'email', default: '', help: 'Must be a verified sender in Brevo.' },
      { key: 'senderName', label: 'Sender name', default: 'MedShelf' },
    ],
    async check(secret) {
      const res = await fetch('https://api.brevo.com/v3/account', {
        headers: { 'api-key': secret, accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Brevo rejected the key (status ${res.status}).`);
      return 'Key works.';
    },
  },
  whatsapp: {
    name: 'WhatsApp Cloud API',
    purpose: 'Saved for a later release. No WhatsApp messages are sent yet',
    secretLabel: 'Access token',
    keyUrl: 'https://developers.facebook.com/apps',
    planned: true,
    fields: [
      { key: 'phoneNumberId', label: 'Phone number ID', default: '', pattern: /^\d{5,25}$/ },
      { key: 'businessAccountId', label: 'Business account ID', default: '', optional: true, pattern: /^\d{5,25}$/ },
      { key: 'templateName', label: 'Reminder template name', default: '', optional: true, pattern: /^[a-z0-9_]{1,512}$/ },
    ],
    async check(secret, settings) {
      const res = await fetch(`https://graph.facebook.com/v23.0/${encodeURIComponent(settings.phoneNumberId)}?fields=id`, {
        headers: { authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Meta rejected the token or phone number ID (status ${res.status}).`);
      return 'Token and phone number ID work.';
    },
  },
};

export function getProvider(id) {
  if (!Object.hasOwn(PROVIDERS, id)) throw notFound('Integration');
  return PROVIDERS[id];
}

const withDefaults = (provider, saved = {}) =>
  Object.fromEntries(provider.fields.map((field) => [field.key, saved[field.key] ?? field.default]));

/** Settings plus the decrypted key, or null when the provider is off or has no key. */
export async function loadIntegration(id) {
  const provider = getProvider(id);
  const doc = await Integration.findOne({ provider: id }).select('+secret').lean();
  if (!doc?.enabled || !doc.secret) return null;
  try {
    return { settings: withDefaults(provider, doc.settings), secret: decrypt(doc.secret) };
  } catch {
    console.error(`The saved ${id} key cannot be decrypted. ENCRYPTION_KEY has probably changed.`);
    return null;
  }
}

export async function describeIntegrations() {
  const docs = await Integration.find().lean();
  return Object.entries(PROVIDERS).map(([id, provider]) => {
    const doc = docs.find((item) => item.provider === id);
    return {
      id,
      name: provider.name,
      purpose: provider.purpose,
      planned: Boolean(provider.planned),
      optional: Boolean(provider.optional),
      secretLabel: provider.secretLabel,
      keyUrl: provider.keyUrl,
      fields: provider.fields.map(({ pattern, ...field }) => field),
      settings: withDefaults(provider, doc?.settings),
      enabled: doc?.enabled ?? false,
      hasSecret: Boolean(doc?.secretHint),
      secretHint: doc?.secretHint ?? '',
      lastCheck: doc?.lastCheck ?? null,
      updatedAt: doc?.updatedAt ?? null,
    };
  });
}

export async function saveIntegration(id, { settings = {}, secret, enabled }) {
  const provider = getProvider(id);
  const clean = {};
  for (const field of provider.fields) {
    let value = settings[field.key] ?? '';
    if (field.type === 'number') {
      value = Number(value);
      if (!Number.isInteger(value) || value < field.min || value > field.max) {
        throw badRequest(`${field.label} must be a whole number between ${field.min} and ${field.max}.`);
      }
    } else {
      value = String(value).trim();
      if (!value && !field.optional) throw badRequest(`${field.label} is required.`);
      if (value && field.pattern && !field.pattern.test(value)) throw badRequest(`${field.label} does not look right.`);
      if (value && field.type === 'email' && !isEmail(value)) throw badRequest(`${field.label} must be an email address.`);
      if (value.length > 512) throw badRequest(`${field.label} is too long.`);
    }
    clean[field.key] = value;
  }
  const update = { settings: clean, enabled, lastCheck: null };
  if (secret) {
    update.secret = encrypt(secret);
    update.secretHint = secret.length >= 12 ? `••••${secret.slice(-4)}` : '••••';
  } else if (!(await Integration.exists({ provider: id, secretHint: { $ne: '' } }))) {
    throw badRequest(`${provider.secretLabel} is required.`);
  }
  await Integration.findOneAndUpdate({ provider: id }, { $set: update }, { upsert: true, setDefaultsOnInsert: true });
}

export async function checkIntegration(id) {
  const provider = getProvider(id);
  const loaded = await loadIntegration(id);
  if (!loaded) throw badRequest('Save a key and turn this integration on first.');
  let result;
  try {
    result = { ok: true, message: await provider.check(loaded.secret, loaded.settings) };
  } catch (error) {
    const unreachable = error.name === 'TimeoutError' || error instanceof TypeError;
    result = { ok: false, message: unreachable ? `Could not reach ${provider.name}. Try again.` : error.message };
  }
  result.at = new Date();
  await Integration.updateOne({ provider: id }, { $set: { lastCheck: result } });
  return result;
}
