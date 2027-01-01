import { Integration } from '../models/index.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { razorpay } from './razorpay.js';
import { testVision, THINKING } from './vision.js';

const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';
const NOT_A_READER = /tts|audio|live|embedding|-image|computer-use|robotics|aqa|veo|imagen/;
// Shown until a key is saved. After that the list comes from Google.
const MODELS = [
  { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
  { value: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite' },
  { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { value: 'gemini-helium', label: 'Gemini Helium' },
];

/** Everything the admin panel needs to draw the form for a provider, and to check its key. */
export const PROVIDERS = {
  gemini: {
    name: 'Google Gemini',
    optional: true,
    purpose: 'Reads medicine photos in place of PingPharma\'s own agent',
    switchLabel: 'Use an API key to read photos',
    switchHelp: 'On: every photo is sent to Google Gemini with your key. Off: PingPharma\'s own agent reads photos on this server, and no key is used.',
    secretLabel: 'API key',
    keyUrl: 'https://aistudio.google.com/api-keys',
    fields: [
      { key: 'model', label: 'Model', type: 'select', options: MODELS, default: 'gemini-3.5-flash-lite', pattern: /^[a-z0-9.-]{3,60}$/, help: 'Reads every photo. Lite models cost the least.' },
      { key: 'secondModel', label: 'Second opinion model', type: 'select', options: MODELS, default: 'gemini-helium', optional: true, pattern: /^[a-z0-9.-]{3,60}$/, help: 'Re-reads a photo only when the expiry date is unclear. Costs more per scan. Choose None to turn it off.' },
      { key: 'monthlyScanLimit', label: 'Photo reads per user each month', type: 'number', default: 300, min: 1, max: 100000, help: 'Keeps the AI bill predictable.' },
    ],
    async check(secret, settings) {
      const { model, secondModel } = settings;
      await testVision(secret, model, THINKING.main);
      if (!secondModel || secondModel === model) return `Key works. ${model} can read photos.`;
      await testVision(secret, secondModel, THINKING.second);
      return `Key works. ${model} and ${secondModel} can read photos.`;
    },
    async listModels(secret) {
      const res = await fetch(`${GEMINI}?pageSize=1000`, { headers: { 'x-goog-api-key': secret }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Google rejected the key (status ${res.status}).`);
      const { models = [] } = await res.json();
      return models
        .map((model) => ({ value: model.name.replace(/^models\//, ''), label: model.displayName || model.name, methods: model.supportedGenerationMethods }))
        .filter(({ value, methods }) => value.startsWith('gemini-') && !NOT_A_READER.test(value) && (!methods || methods.includes('generateContent')))
        .map(({ value, label }) => ({ value, label }));
    },
  },
  brevo: {
    name: 'Brevo',
    purpose: 'Sends reminder, verification and password emails',
    secretLabel: 'API key',
    keyUrl: 'https://app.brevo.com/settings/keys/api',
    fields: [
      { key: 'senderEmail', label: 'Sender email', type: 'email', default: '', help: 'Must be a verified sender in Brevo.' },
      { key: 'senderName', label: 'Sender name', default: 'PingPharma' },
      { key: 'replyTo', label: 'Reply-to email', type: 'email', default: '', optional: true, help: 'Where replies from users should go.' },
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
    purpose: 'Sends reminders on WhatsApp to users whose plan includes them',
    secretLabel: 'Access token',
    keyUrl: 'https://developers.facebook.com/apps',
    optional: true,
    switchLabel: 'Send WhatsApp reminders',
    switchHelp: 'Needs a template approved by Meta: type Utility, with the text "Hello {{1}}, your medicine reminder from PingPharma: {{2}}. Check these first: {{3}}. Open your shelf to see all."',
    fields: [
      { key: 'phoneNumberId', label: 'Phone number ID', default: '', pattern: /^\d{5,25}$/ },
      { key: 'businessAccountId', label: 'Business account ID', default: '', optional: true, pattern: /^\d{5,25}$/, help: 'Lets Check connection see if the template is approved.' },
      { key: 'templateName', label: 'Reminder template name', default: '', pattern: /^[a-z0-9_]{1,512}$/, help: 'As named in WhatsApp Manager.' },
      { key: 'templateLanguage', label: 'Template language code', default: 'en', pattern: /^[a-z]{2,3}(_[A-Z]{2})?$/, help: 'As chosen for the template, such as en, en_US or hi.' },
    ],
    async check(secret, settings) {
      const res = await fetch(`https://graph.facebook.com/v23.0/${encodeURIComponent(settings.phoneNumberId)}?fields=id`, {
        headers: { authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Meta rejected the token or phone number ID (status ${res.status}).`);
      if (!settings.businessAccountId) return 'Token and phone number ID work. The template was not checked.';
      const list = await fetch(`https://graph.facebook.com/v23.0/${settings.businessAccountId}/message_templates?fields=name,status,language&limit=100&name=${encodeURIComponent(settings.templateName)}`, {
        headers: { authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!list.ok) throw new Error(`The phone number works, but Meta refused the business account ID (status ${list.status}).`);
      const { data = [] } = await list.json();
      const template = data.find(({ name, language }) => name === settings.templateName && language === settings.templateLanguage);
      if (!template) throw new Error(`No template named ${settings.templateName} in language ${settings.templateLanguage} was found.`);
      if (template.status !== 'APPROVED') throw new Error(`The template is not approved yet. Its status is ${template.status.toLowerCase()}.`);
      return 'Everything works, and the template is approved.';
    },
  },
  razorpay: {
    name: 'Razorpay',
    purpose: 'Takes payments for plans, on Razorpay\'s own secure page',
    secretLabel: 'Key secret',
    keyUrl: 'https://dashboard.razorpay.com/app/website-app-settings/api-keys',
    fields: [{ key: 'keyId', label: 'Key ID', default: '', pattern: /^rzp_(test|live)_[A-Za-z0-9]{6,40}$/, help: 'Starts with rzp_test_ for trying it out, or rzp_live_ for real payments.' }],
    async check(secret, settings) {
      await razorpay({ secret, settings }, '/payment_links?count=1');
      return settings.keyId.startsWith('rzp_test_') ? 'Keys work, in test mode. No real money is taken.' : 'Keys work. Payments are live.';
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
export async function loadIntegration(id, { evenIfOff = false } = {}) {
  const provider = getProvider(id);
  const doc = await Integration.findOne({ provider: id }).select('+secret').lean();
  if (!doc?.secret || !(doc.enabled || evenIfOff)) return null;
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
      switchLabel: provider.switchLabel ?? 'Turned on',
      switchHelp: provider.switchHelp ?? '',
      liveModels: Boolean(provider.listModels),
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

export async function removeIntegration(id) {
  getProvider(id);
  await Integration.deleteOne({ provider: id });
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

/** The models the saved key can use, for the drop-downs in the admin panel. */
export async function listModels(id) {
  const provider = getProvider(id);
  const loaded = provider.listModels && (await loadIntegration(id, { evenIfOff: true }));
  if (!loaded) throw badRequest('Save a key first.');
  try {
    return await provider.listModels(loaded.secret);
  } catch (error) {
    console.error(`Listing ${id} models failed:`, error.message);
    throw badRequest('The list of models could not be loaded from Google. Check the key.');
  }
}
