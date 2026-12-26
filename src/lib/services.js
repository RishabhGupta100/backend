// Brevo, R2 and Razorpay settings that a super admin saved in the panel. They are encrypted before they reach the
// database, so a leaked database alone can't reveal them, and they win over the ones in the environment.
import { config } from '../config.js'
import { ServiceKey } from '../models/index.js'
import { lock, unlock } from './seal.js'

const read = {
  email: () => ({ key: config.brevoKey, from: config.mailFrom }),
  storage: () => config.r2,
  payments: () => config.razorpay,
}
const write = {
  email: (x) => { config.brevoKey = x.key; config.mailFrom = x.from },
  storage: (x) => { config.r2 = x },
  payments: (x) => { config.razorpay = x },
}
const works = { email: () => !!config.brevoKey, storage: () => config.hasR2, payments: () => config.hasPay }
export const SERVICES = Object.keys(read)
const ENV = Object.fromEntries(SERVICES.map((id) => [id, read[id]()]))
const source = {} // panel, env, unreadable or null

function use(id, value, from) { write[id](value); source[id] = from }
function fromEnv(id) { use(id, ENV[id], null); if (works[id]()) source[id] = 'env' }

/** Runs once at start-up. */
export async function loadServices() {
  SERVICES.forEach(fromEnv)
  for (const row of await ServiceKey.find().lean()) {
    try { use(row._id, unlock(row._id, row.sealed), 'panel') } catch {
      source[row._id] = 'unreadable'
      console.error(`The saved ${row._id} keys can't be read, because JWT_SECRET has changed. Enter them again in Admin > Settings.`)
    }
  }
}
export async function saveService(id, value) {
  await ServiceKey.updateOne({ _id: id }, { sealed: lock(id, value) }, { upsert: true })
  use(id, value, 'panel')
}
export async function removeService(id) {
  await ServiceKey.deleteOne({ _id: id })
  fromEnv(id)
}

const end = (s) => (s ? s.slice(-4) : null)
/** What the panel may see. Secrets are cut down to their last four characters. */
export const serviceInfo = () => ({
  email: { ok: !!config.brevoKey, source: source.email ?? null, from: config.brevoKey ? config.mailFrom.email : null, name: config.mailFrom.name, keyEnd: end(config.brevoKey) },
  storage: { ok: config.hasR2, source: source.storage ?? null, account: config.r2.account ?? '', bucket: config.r2.bucket ?? '', publicUrl: config.r2.publicUrl, keyEnd: end(config.r2.key), secretEnd: end(config.r2.secret) },
  // The key ID is public: the payment window needs it in the browser.
  payments: { ok: config.hasPay, source: source.payments ?? null, test: config.payMode === 'test', key: config.razorpay.key ?? '', secretEnd: end(config.razorpay.secret), webhookEnd: end(config.razorpay.webhook), topups: !!config.razorpay.topups, webhookUrl: `${config.apiUrl}/api/payments/webhook` },
})
