import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from '../config.js'
import { HttpError } from './http.js'

/** Calls Razorpay. `keys` tries out ones that aren't saved yet. */
async function ask(method, path, body, keys = config.razorpay) {
  let res
  let data
  try {
    res = await fetch(`https://api.razorpay.com/v1${path}`, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Basic ${Buffer.from(`${keys.key}:${keys.secret}`).toString('base64')}`, ...(body && { 'Content-Type': 'application/json' }) },
    })
    data = await res.json()
  } catch (e) {
    console.error('Razorpay unreachable:', e.message)
    throw new HttpError(502, "We couldn't reach the payment service. Try again in a minute.")
  }
  if (!res.ok) {
    console.error('Razorpay refused:', res.status, data?.error?.description)
    throw new HttpError(502, 'The payment service refused this. Nothing was charged. Try again later.')
  }
  return data
}
const paise = (rupees) => rupees * 100
const id = (s) => encodeURIComponent(s)

export const testKeys = (keys) => ask('GET', '/orders?count=1', undefined, keys)
export const createOrder = (receipt, amount) => ask('POST', '/orders', { amount: paise(amount), currency: 'INR', receipt })

const hmac = (text, key) => createHmac('sha256', key).update(text).digest()
function sameSign(expected, given) {
  const b = Buffer.from(String(given ?? ''), 'hex')
  return b.length === expected.length && timingSafeEqual(expected, b)
}
export const signedCheckout = (order, payment, signature) => sameSign(hmac(`${order}|${payment}`, config.razorpay.secret), signature)
export const signedWebhook = (raw, signature) => !!config.razorpay.webhook && sameSign(hmac(raw, config.razorpay.webhook), signature)

/** The payment that really paid this order in full, asked from Razorpay itself, or null. */
export async function paidBy(order, amount) {
  const { items } = await ask('GET', `/orders/${id(order)}/payments`)
  const fits = (p) => p.order_id === order && p.amount === paise(amount) && p.currency === 'INR'
  const done = items.find((p) => fits(p) && p.status === 'captured')
  if (done) return done.id
  // Only accounts that switched off automatic capture get here.
  const waiting = items.find((p) => fits(p) && p.status === 'authorized')
  if (!waiting) return null
  const p = await ask('POST', `/payments/${id(waiting.id)}/capture`, { amount: paise(amount), currency: 'INR' })
  return p.status === 'captured' ? p.id : null
}
