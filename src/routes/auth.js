import bcrypt from 'bcryptjs'
import { Router } from 'express'
import { config } from '../config.js'
import { HttpError, need } from '../lib/http.js'
import { checkOtp, issueOtp } from '../lib/otp.js'
import { getSettings } from '../lib/settings.js'
import { signToken } from '../lib/tokens.js'
import { profile } from '../lib/views.js'
import { signedIn } from '../middleware/auth.js'
import { authLimit, loginLimit, writeLimit } from '../middleware/limits.js'
import { auth as rules, body, edits } from '../middleware/validate.js'
import { University, User } from '../models/index.js'

const r = Router()
const ROUNDS = 10
// Compared against when the email is unknown, so both cases take the same time.
const DUMMY = bcrypt.hashSync('no such account', ROUNDS)

async function openSession(u) {
  need(u.status === 'active', 403, `This account is ${u.status}. Write to support to get it reviewed.`)
  if (config.superAdminEmail && u.verified && u.email === config.superAdminEmail) u.role = 'superadmin'
  u.lastLogin = new Date()
  await u.save()
  return { token: signToken(u), user: await profile(u) }
}
const realUni = async (id) => { if (id) need(await University.exists({ _id: id, active: true }), 422, 'Pick a university from the list.') }

r.get('/me', signedIn, async (req, res) => res.json(await profile(req.me)))
r.patch('/me', signedIn, writeLimit, edits(rules.update), async (req, res) => {
  if (req.body.university && req.body.university !== req.me.university) await realUni(req.body.university)
  req.me.set(req.body)
  await req.me.save()
  res.json(await profile(req.me))
})

r.use(authLimit)

r.post('/register', body(rules.register), async (req, res) => {
  const { email, password, name, phone, university } = req.body
  need((await getSettings()).signupsOpen || email === config.superAdminEmail, 403, 'New sign-ups are paused right now. Please try again later.')
  await realUni(university)
  const old = await User.findOne({ email })
  need(!old?.verified, 409, 'This email already has an account. Log in instead.')
  // Checks the resend wait before anything is changed.
  const passwordHash = await bcrypt.hash(password, ROUNDS)
  const sent = await issueOtp(req, email, 'verify')
  try {
    await User.findOneAndUpdate({ email, verified: false }, { name, phone, university, passwordHash }, { upsert: true, setDefaultsOnInsert: true, runValidators: true })
  } catch (e) {
    if (e.code === 11000) throw new HttpError(409, 'This email already has an account. Log in instead.')
    throw e
  }
  res.json(sent)
})

r.post('/login', loginLimit, body(rules.login), async (req, res) => {
  const u = await User.findOne({ email: req.body.email }).select('+passwordHash')
  const ok = await bcrypt.compare(req.body.password, u?.passwordHash ?? DUMMY)
  need(u && ok, 401, "Wrong email or password. Check both and try again.")
  if (!u.verified) return res.json({ needsOtp: true, ...(await issueOtp(req, u.email, 'verify')) })
  res.json(await openSession(u))
})

r.post('/verify-otp', body(rules.verify), async (req, res) => {
  await checkOtp(req.body.email, 'verify', req.body.code)
  const u = await User.findOne({ email: req.body.email })
  need(u, 400, 'This code has expired. Ask for a new one.')
  u.verified = true
  res.json(await openSession(u))
})

r.post('/resend-otp', body(rules.resend), async (req, res) => {
  const { email, purpose } = req.body
  const real = !!(await User.exists({ email, ...(purpose === 'verify' && { verified: false }) }))
  res.json(await issueOtp(req, email, purpose, { real, background: true }))
})

r.post('/forgot', body(rules.forgot), async (req, res) => {
  const real = !!(await User.exists({ email: req.body.email }))
  res.json(await issueOtp(req, req.body.email, 'reset', { real, background: true }))
})

r.post('/reset', body(rules.reset), async (req, res) => {
  const { email, code, password } = req.body
  await checkOtp(email, 'reset', code)
  const u = await User.findOne({ email })
  need(u, 400, 'This code has expired. Ask for a new one.')
  u.passwordHash = await bcrypt.hash(password, ROUNDS)
  u.verified = true
  u.tokenVersion += 1 // signs out every other device
  if (u.status !== 'active') await u.save()
  res.json(await openSession(u))
})

export default r
