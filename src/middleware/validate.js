import { z } from 'zod'
import { HttpError, need } from '../lib/http.js'

const run = (schema, value) => {
  const r = schema.safeParse(value ?? {})
  if (r.success) return r.data
  const i = r.error.issues[0]
  // Our own rules carry a readable message; zod's defaults get the field name in front.
  throw new HttpError(422, i.path.length && /^(Invalid|Too|Unrecognized)/.test(i.message) ? `Check the ${i.path[0]} field.` : i.message)
}
export const body = (schema) => (req, _res, next) => { req.body = run(schema, req.body); next() }
export const query = (schema) => (req, _res, next) => { req.q = run(schema, req.query); next() }
/** For router.param: refuses ids that can't exist, before they reach the database. */
export const objectId = (_req, _res, next, id) => { need(/^[a-f\d]{24}$/i.test(id), 404, "We can't find that."); next() }

const text = (min, max, msg) => z.string({ error: msg }).trim().min(min, msg).max(max, `Keep it under ${max} characters.`)
const rupees = (msg) => z.number({ error: msg }).int(msg).min(1, msg).max(9999999, msg)
const maybeRupees = rupees('Enter a valid price.').nullish().transform((v) => v ?? null)

const email = z.string({ error: 'Enter a valid email address.' }).trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'))
// bcrypt ignores anything past 72 bytes, so longer passwords are refused rather than silently cut.
const password = z.string({ error: 'Use at least 8 characters.' }).min(8, 'Use at least 8 characters.').refine((p) => Buffer.byteLength(p) <= 72, 'Use a shorter password (up to 72 characters).')
const phone = z.string({ error: 'Enter a 10-digit mobile number.' }).transform((p) => p.replace(/[\s-]/g, '')).refine((p) => /^(\+?91)?[6-9]\d{9}$/.test(p), 'Enter a 10-digit mobile number.').transform((p) => `+91 ${p.slice(-10, -5)} ${p.slice(-5)}`)
const university = z.string().max(80).nullish().transform((v) => v || null)
const name = text(2, 80, 'Enter your name.')
const code = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.')
const purpose = z.enum(['verify', 'reset'])

export const auth = {
  register: z.object({ name, email, phone, university, password }),
  login: z.object({ email, password: z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.').max(200) }),
  verify: z.object({ email, code }),
  resend: z.object({ email, purpose }),
  forgot: z.object({ email }),
  reset: z.object({ email, code, password }),
  update: z.object({ name, phone, university, emails: z.boolean() }).partial(),
  change: z.object({ current: z.string({ error: 'Enter your current password.' }).min(1, 'Enter your current password.').max(200), password }),
}

const media = {
  photos: z.array(z.string().max(500)).min(1, 'Add at least one photo.').max(8, 'You can add up to 8 photos.').transform((a) => [...new Set(a)]),
  video: z.string().max(500).nullish().transform((v) => v || null),
}
const title = text(5, 70, 'Write a title of at least 5 characters.')
export const product = z.object({
  ...media, title,
  category: text(1, 60, 'Pick a category.') /* checked against the admin's list in routes/listings.js */,
  condition: z.enum(['new', 'like-new', 'good', 'fair'], 'Pick a condition.'),
  price: rupees('Enter your price.'),
  originalPrice: maybeRupees,
  negotiable: z.boolean(),
  description: text(20, 1200, 'Write a description of at least 20 characters.'),
  pickup: text(1, 60, 'Say where the buyer can collect it.'),
  university: text(1, 80, 'Pick your university.'),
})
export const productEdit = product.partial().extend({ sold: z.boolean().optional() })

const hour = z.number().int().min(0).max(24)
export const space = z.object({
  ...media, title,
  category: text(1, 60, 'Pick a category.'),
  description: text(20, 1500, 'Write a description of at least 20 characters.'),
  city: text(1, 60, 'Enter the city.'), area: text(1, 80, 'Enter the area.'), address: text(1, 300, 'Enter the full address.'),
  hourlyPrice: maybeRupees, dailyPrice: maybeRupees,
  capacity: z.number({ error: 'Enter how many people fit.' }).int().min(1, 'Enter how many people fit.').max(100000),
  amenities: z.array(z.string().max(40)).max(30),
  rules: z.array(z.string().trim().min(1).max(200)).max(20),
  openDays: z.array(z.number().int().min(0).max(6)).min(1, 'Pick at least one day.').transform((d) => [...new Set(d)].sort()),
  openHour: hour, closeHour: hour,
})
  .refine((s) => s.hourlyPrice || s.dailyPrice, 'Set an hourly price, a daily price or both.')
  .refine((s) => s.closeHour > s.openHour, 'Closing time must be after opening time.')

export const report = z.object({ reason: text(1, 200, 'Pick a reason.') })
export const booking = z.object({
  space: z.string().regex(/^[a-f\d]{24}$/i, "We can't find that space."),
  mode: z.enum(['hourly', 'daily']),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a valid date.'),
  days: z.number().int().min(1).max(14).nullish(),
  startHour: hour.nullish(), endHour: hour.nullish(),
  guests: z.number().int().min(1, 'Enter how many people are coming.'),
  note: z.string().trim().max(300).nullish().transform((v) => v || ''),
})
export const bookingStatus = z.object({ status: z.enum(['confirmed', 'declined', 'cancelled']) })
export const presign = z.object({ folder: z.enum(['products', 'spaces']), contentType: z.string().max(60), size: z.number().int().positive() })

// Query strings
const opt = (s) => z.preprocess((v) => (v === '' ? undefined : v), s.optional())
const num = opt(z.coerce.number().min(0).max(1e9))
const csv = opt(z.string().max(4000).transform((s) => s.split(',').filter(Boolean)))
const page = { limit: z.preprocess((v) => v || undefined, z.coerce.number().int().min(1).max(480).default(24)) }
const str = opt(z.string().trim().max(100))
export const browse = z.object({
  ...page, ids: z.string().max(12000).optional(), q: str, category: str, min: num, max: num, sort: opt(z.enum(['low', 'high', 'new'])).catch(undefined),
  university: str, condition: csv, city: str, near: str, mode: opt(z.enum(['hourly', 'daily'])).catch(undefined), capacity: num, amenities: csv,
})
export const campusAlert = z.object({ email: email.optional() })
export const uniSearch = z.object({ ...page, q: str })
const id24 = z.string().regex(/^[a-f\d]{24}$/i, "We can't find that.")
const which = z.enum(['campus', 'spaces'])
export const section = z.object({ section: which })
export const chatList = z.object({ ...page, section: which })
export const chatPage = z.object({ before: opt(id24) })
const message = text(1, 1000, 'Write a message first.')
export const chatText = z.object({ text: message })
export const chatStart = z.object({ kind: z.enum(['products', 'spaces']), listing: id24, text: message, guest: id24.nullish() })
export const chatBlock = z.object({ blocked: z.boolean() })
export const spaceReview = z.object({ stars: z.number({ error: 'Pick a number of stars.' }).int().min(1, 'Pick a number of stars.').max(5), text: z.string().trim().max(600, 'Keep the review under 600 characters.').default('') })
export const confirmDelete = z.object({ password: z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.').max(200) })
// Unknown ids are dropped, not refused: a browser may still hold some from an old version.
const idList = z.array(z.string().max(60)).max(1000).transform((a) => [...new Set(a.filter((x) => /^[a-f\d]{24}$/i.test(x)))].slice(0, 480))
export const saved = z.object({ products: idList, spaces: idList })
export const adminListings = z.object({ ...page, q: str, status: opt(z.enum(['pending', 'approved', 'rejected', 'reported'])) })
export const adminUsers = z.object({ ...page, q: str, status: opt(z.enum(['active', 'suspended', 'blocked'])), university: str })
export const adminBookings = z.object({ ...page, status: opt(z.enum(['pending', 'confirmed', 'declined', 'cancelled'])) })
export const review = z.object({ status: z.enum(['approved', 'rejected']).optional(), reason: z.string().trim().max(300).nullish(), clearReports: z.boolean().optional() })
export const userEdit = z.object({ status: z.enum(['active', 'suspended', 'blocked']).optional(), role: z.enum(['user', 'admin', 'superadmin']).optional() })
const uniName = text(2, 120, 'Enter the name.')
const uniCity = text(2, 60, 'Enter the city.')
const uniState = z.string().trim().max(60)
export const uni = z.object({ name: uniName, city: uniCity, state: uniState.default('') })
export const uniEdit = z.object({ name: uniName, city: uniCity, state: uniState, active: z.boolean() }).partial()

/**
 * For partial edits. Keeps only the fields that were really sent: some rules above turn a missing
 * field into null, which would otherwise wipe stored values.
 */
export const edits = (schema) => (req, _res, next) => {
  const sent = Object.keys(req.body ?? {})
  req.body = Object.fromEntries(Object.entries(run(schema, req.body)).filter(([k]) => sent.includes(k)))
  next()
}

const choices = z.array(z.object({ value: z.string().max(60).nullish(), label: text(2, 40, 'Every category needs a name of at least 2 characters.'), active: z.boolean() }))
  .max(40, 'Keep it to 40 categories.')
  .refine((l) => l.some((c) => c.active), 'Keep at least one category visible.')
  .refine((l) => new Set(l.map((c) => c.label.toLowerCase())).size === l.length, 'Two categories have the same name.')
export const settings = z.object({
  announcement: z.object({ text: z.string().trim().max(160, 'Keep the notice under 160 characters.'), on: z.boolean() }).refine((a) => !a.on || a.text, 'Write the notice before you switch it on.'),
  support: z.object({ email: z.union([z.literal(''), email]), phone: z.string().trim().max(20) }),
  signupsOpen: z.boolean(),
  approval: z.object({ products: z.boolean(), spaces: z.boolean() }),
  productCategories: choices, spaceCategories: choices,
  amenities: z.array(text(2, 40, 'Every amenity needs a name.')).max(60).transform((a) => [...new Set(a)]),
}).partial()
// Service keys. An empty key means "keep the one already saved".
const pw = z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.').max(200)
const secretKey = z.string().trim().max(400).regex(/^[\x21-\x7e]*$/, 'That key has a space or an odd character in it. Copy it again.').default('')
export const emailService = z.object({ password: pw, key: secretKey, from: email, name: text(1, 60, 'Enter the sender name.') })
export const storageService = z.object({
  password: pw, key: secretKey, secret: secretKey,
  account: z.string().trim().toLowerCase().regex(/^[a-f\d]{32}$/, 'The account ID is 32 letters and numbers. Copy it from the R2 page in Cloudflare.'),
  bucket: z.string().trim().regex(/^[a-z\d][a-z\d-]{1,61}[a-z\d]$/, 'Enter the bucket name exactly as it is in Cloudflare.'),
  publicUrl: z.string().trim().max(200).transform((u) => u.replace(/\/+$/, '')).refine((u) => /^https:\/\/([a-z\d-]+\.)+[a-z]{2,}$/i.test(u), 'Enter the public address, like https://photos.example.com.'),
})
export const paymentService = z.object({ password: pw, key: z.string().trim().regex(/^rzp_(test|live)_[A-Za-z\d]{8,40}$/, 'The key ID starts with rzp_test_ or rzp_live_. Copy it from the Razorpay dashboard.'), secret: secretKey, webhook: secretKey, topups: z.boolean().default(false) })
export const serviceRemove = z.object({ password: pw })
export const payStart = z.object({ purpose: z.enum(['product', 'booking']), id: id24, method: z.enum(['razorpay', 'wallet']) })
export const payVerify = z.object({ payment: z.string().max(60), signature: z.string().max(200) })
const sum = (min, max) => z.number({ error: 'Enter an amount.' }).int('Enter whole rupees.').min(min, `The smallest amount is ₹${min}.`).max(max, `The largest amount is ₹${max.toLocaleString('en-IN')} at a time.`)
export const topup = z.object({ amount: sum(10, 10000) })
export const withdraw = z.object({
  amount: sum(100, 100000), password: pw,
  upi: z.string().trim().toLowerCase().max(100).regex(/^[a-z\d._-]{2,}@[a-z\d.]{2,}$/, 'Enter a UPI ID like name@bank.').optional(),
  holder: z.string().trim().min(2, 'Enter the account holder\'s name.').max(80).optional(),
  account: z.string().trim().regex(/^\d{9,18}$/, 'Enter the account number, 9 to 18 digits.').optional(),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z\d]{6}$/, 'Enter the 11-character IFSC code.').optional(),
}).refine((w) => w.upi || (w.holder && w.account && w.ifsc), 'Enter a UPI ID or your bank details.').transform(({ upi, ...w }) => (upi ? { amount: w.amount, password: w.password, upi } : w))
export const withdrawalEdit = z.object({ status: z.enum(['paid', 'rejected']), reference: z.string().trim().max(60).default(''), reason: z.string().trim().max(200).default('') })
  .refine((w) => w.status !== 'paid' || w.reference.length >= 4, 'Enter the transfer reference (UTR), so the person can trace it.')
  .refine((w) => w.status !== 'rejected' || w.reason.length >= 3, 'Tell the person why.')
export const paymentEdit = z.object({ action: z.enum(['release', 'refund']) })
export const teamAdd = z.object({ email, role: z.enum(['admin', 'superadmin']) })
