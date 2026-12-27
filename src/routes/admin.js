import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import { config } from '../config.js'
import { HttpError, need } from '../lib/http.js'
import { logAdmin } from '../lib/log.js'
import { closeStreams, notify } from '../lib/live.js'
import { send } from '../lib/mail.js'
import { checkPassword } from '../lib/password.js'
import { rate } from '../lib/rate.js'
import { giveBack, refund, release, tx } from '../lib/pay.js'
import { testKeys } from '../lib/razorpay.js'
import { unlock } from '../lib/seal.js'
import { removeService, saveService, SERVICES, serviceInfo } from '../lib/services.js'
import { getSettings, saveSettings } from '../lib/settings.js'
import { testStorage } from '../lib/storage.js'
import { addDays, nowIn, ZONE } from '../lib/time.js'
import { bookings, chats, listing, listings, payments, profile, profiles } from '../lib/views.js'
import { adminOnly, isAdmin } from '../middleware/auth.js'
import { serviceLimit } from '../middleware/limits.js'
import * as v from '../middleware/validate.js'
import { AdminLog, Booking, Chat, Message, Payment, Review, Product, Space, University, User, Wallet, Withdrawal } from '../models/index.js'
import { contains } from './listings.js'
import { findUniversities, notifyCampusAlerts, withCounts } from './universities.js'

const r = Router()
r.use(adminOnly)
r.param('id', v.objectId)
const ROLE = { user: 'a normal user', admin: 'an admin', superadmin: 'a super admin' }
const bossOnly = (req, _res, next) => { need(req.me.role === 'superadmin', 403, 'Only a super admin can do this.'); next() }
const NEW = { createdAt: -1, _id: -1 }

const byStatus = async (Model) => {
  const rows = await Model.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }])
  return { total: rows.reduce((n, x) => n + x.n, 0), ...Object.fromEntries(rows.map((x) => [x._id, x.n])) }
}
const listingCounts = async (Model) => {
  const [c, reported] = await Promise.all([byStatus(Model), Model.countDocuments({ 'reports.0': { $exists: true } })])
  return { pending: 0, approved: 0, rejected: 0, ...c, reported }
}

r.get('/stats', async (_req, res) => {
  const today = nowIn().date
  const first = addDays(today, -13)
  const start = (d) => new Date(`${d}T00:00:00+05:30`)
  const [users, universities, products, spaces, booked, reported, perDay, u, p, s, b, waiting, problems] = await Promise.all([
    byStatus(User), University.countDocuments({ active: true }), listingCounts(Product), listingCounts(Space), byStatus(Booking), Chat.countDocuments({ 'reports.0': { $exists: true } }),
    User.aggregate([{ $match: { createdAt: { $gte: start(first) } } }, { $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: ZONE } }, n: { $sum: 1 } } }]),
    User.find({ status: { $ne: 'deleted' } }, 'name createdAt').sort(NEW).limit(7).lean(), Product.find({}, 'title createdAt').sort(NEW).limit(7).lean(),
    Space.find({}, 'title createdAt').sort(NEW).limit(7).lean(), Booking.find({}, 'spaceTitle createdAt guest').sort(NEW).limit(7).populate('guest', 'name').lean(),
    Withdrawal.countDocuments({ status: 'pending', mode: config.payMode }), Payment.countDocuments({ status: 'problem', mode: config.payMode }),
  ])
  const days = new Map(perDay.map((x) => [x._id, x.n]))
  const item = (type, text) => (x) => ({ id: String(x._id), type, text: text(x), at: x.createdAt })
  res.json({
    users: users.total - (users.deleted ?? 0), activeUsers: users.active ?? 0, universities, products, spaces,
    chats: { reported }, payments: { withdrawals: waiting, problems },
    bookings: { total: booked.total, pending: booked.pending ?? 0, confirmed: booked.confirmed ?? 0 },
    signups: [...Array(14)].map((_, i) => addDays(first, i)).map((d) => ({ date: start(d).toISOString(), count: days.get(d) ?? 0 })),
    activity: [
      ...u.map(item('user', (x) => `${x.name} joined`)), ...p.map(item('product', (x) => `${x.title} listed`)),
      ...s.map(item('space', (x) => `${x.title} listed`)), ...b.map(item('booking', (x) => `${x.guest?.name ?? 'Someone'} asked for ${x.spaceTitle}`)),
    ].sort((x, y) => y.at - x.at).slice(0, 7),
  })
})

for (const [kind, Model] of [['products', Product], ['spaces', Space]]) {
  r.get(`/${kind}`, v.query(v.adminListings), async (req, res) => {
    const { q, status, limit } = req.q
    const f = status === 'reported' ? { 'reports.0': { $exists: true } } : status ? { status } : {}
    if (q) f.$or = [{ title: contains(q) }, { owner: { $in: await User.find({ name: contains(q) }).limit(500).distinct('_id') } }]
    const [docs, total] = await Promise.all([Model.find(f).sort(NEW).limit(limit).lean(), Model.countDocuments(f)])
    res.json({ items: await listings(kind, docs, req.me), total })
  })
  r.patch(`/${kind}/:id`, v.body(v.review), async (req, res) => {
    const { status, reason, clearReports } = req.body
    need(status !== 'rejected' || reason, 422, 'Tell the owner why you are rejecting this.')
    const l = await Model.findById(req.params.id)
    need(l, 404, "We can't find that listing.")
    const wasApproved = l.status === 'approved'
    if (clearReports) l.reports = []
    if (status) l.set({ status, reason: status === 'rejected' ? reason : null })
    await l.save()
    if (kind === 'products' && status === 'approved' && !wasApproved) notifyCampusAlerts(l).catch(() => {})
    const what = `the ${kind === 'spaces' ? 'space' : 'item'} "${l.title}"`
    if (status && !l.owner.equals(req.me._id)) {
      const space = kind === 'spaces'
      await notify(l.owner, space ? 'spaces' : 'campus', status === 'approved' ? `"${l.title}" is live.` : `"${l.title}" needs a change: ${reason}`, status !== 'approved' ? (space ? '/account/spaces' : '/account/items') : space ? `/spaces/${l._id}` : `/campus/${l.university}/${l._id}`)
    }
    if (status) await logAdmin(req.me, status === 'approved' ? `Approved ${what}` : `Rejected ${what}: ${reason}`)
    else if (clearReports) await logAdmin(req.me, `Cleared reports on ${what}`)
    res.json(await listing(kind, l.toObject(), req.me))
  })
}

r.get('/users', v.query(v.adminUsers), async (req, res) => {
  const { q, status, university, limit } = req.q
  const f = { status: status ?? { $ne: 'deleted' }, ...(university && { university }) }
  if (q) f.$or = ['name', 'email', 'phone'].map((k) => ({ [k]: contains(q) }))
  const [docs, total] = await Promise.all([User.find(f).sort(NEW).limit(limit).lean(), User.countDocuments(f)])
  res.json({ items: await profiles(docs), total })
})
r.get('/users/:id', async (req, res) => {
  const u = await User.findById(req.params.id).lean()
  need(u, 404, "We can't find that user.")
  const own = async (kind, Model) => listings(kind, await Model.find({ owner: u._id }).sort(NEW).limit(100).lean(), req.me)
  const [info, products, spaces, count] = await Promise.all([profile(u), own('products', Product), own('spaces', Space), Booking.countDocuments({ guest: u._id })])
  res.json({ ...info, products, spaces, bookings: count })
})
r.patch('/users/:id', v.body(v.userEdit), async (req, res) => {
  const { status, role } = req.body
  const u = await User.findById(req.params.id)
  need(u, 404, "We can't find that user.")
  need(!u._id.equals(req.me._id), 400, "You can't change your own access.")
  need(u.status !== 'deleted', 409, 'This person deleted their account.')
  need(req.me.role === 'superadmin' || (!isAdmin(u) && !role), 403, 'Only a super admin can do this.')
  need(!role || role !== 'user' || u.email !== config.superAdminEmail, 400, 'This account is the owner set in SUPER_ADMIN_EMAIL.')
  const did = []
  if (role && role !== u.role) { u.role = role; did.push(`Made ${u.name} (${u.email}) ${ROLE[role]}`) }
  if (status && status !== u.status) {
    u.status = status
    did.push(`${{ active: 'Restored', suspended: 'Suspended', blocked: 'Blocked' }[status]} ${u.name} (${u.email})`)
    if (status !== 'active') u.tokenVersion += 1
    const hidden = status !== 'active'
    await Promise.all([Product, Space].map((M) => M.updateMany({ owner: u._id }, { hidden }, { timestamps: false })))
  }
  await u.save()
  if (u.status !== 'active') closeStreams(u._id)
  for (const text of did) await logAdmin(req.me, text)
  res.json(await profile(u))
})

const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
r.get('/universities', v.query(v.uniSearch), async (req, res) => {
  const { docs, total } = await findUniversities({ ...req.q, all: true })
  res.json({ items: await withCounts(docs, { users: true }), total })
})
r.post('/universities', v.body(v.uni), async (req, res) => {
  need(!(await University.exists({ name: new RegExp(`^${contains(req.body.name).source}$`, 'i') })), 409, 'This university is already on the list.')
  let _id = slug(req.body.name)
  if (!_id || (await University.exists({ _id }))) _id = `${_id || 'uni'}-${randomUUID().slice(0, 6)}`
  const u = await University.create({ _id, ...req.body })
  await logAdmin(req.me, `Added the university ${u.name}`)
  res.status(201).json((await withCounts([u.toObject()], { users: true }))[0])
})
const uni = async (id) => { const u = await University.findById(String(id)); need(u, 404, "We can't find that university."); return u }
r.patch('/universities/:slug', v.edits(v.uniEdit), async (req, res) => {
  const u = await uni(req.params.slug)
  u.set(req.body)
  await u.save()
  await logAdmin(req.me, 'active' in req.body ? `${u.active ? 'Activated' : 'Deactivated'} ${u.name}` : `Edited the university ${u.name}`)
  res.json((await withCounts([u.toObject()], { users: true }))[0])
})
r.delete('/universities/:slug', async (req, res) => {
  const u = await uni(req.params.slug)
  const inUse = (await User.exists({ university: u._id })) || (await Product.exists({ university: u._id }))
  need(!inUse, 409, 'This university has users or listings. Deactivate it instead.')
  await u.deleteOne()
  await logAdmin(req.me, `Removed the university ${u.name}`)
  res.json({ ok: true })
})

r.get('/bookings', v.query(v.adminBookings), async (req, res) => {
  const { status, limit } = req.q
  const f = status ? { status } : {}
  const [docs, total] = await Promise.all([Booking.find(f).sort(NEW).limit(limit).populate('space').lean(), Booking.countDocuments(f)])
  res.json({ items: await bookings(docs, req.me), total })
})

r.get('/logs', v.query(v.adminBookings), async (req, res) => {
  const [rows, total] = await Promise.all([AdminLog.find().sort(NEW).limit(req.q.limit).lean(), AdminLog.countDocuments()])
  res.json({ items: rows.map((l) => ({ id: String(l._id), by: l.byName, text: l.text, at: l.createdAt })), total })
})

// Admins can read a conversation only after someone in it reported it.
r.get('/chats', v.query(v.adminBookings), async (req, res) => {
  const f = { 'reports.0': { $exists: true } }
  const [docs, total] = await Promise.all([Chat.find(f).sort({ 'last.at': -1 }).limit(req.q.limit).lean(), Chat.countDocuments(f)])
  res.json({ items: await chats(docs, req.me, { reports: true }), total })
})
r.get('/chats/:id', async (req, res) => {
  const c = await Chat.findOne({ _id: req.params.id, 'reports.0': { $exists: true } }).lean()
  need(c, 404, 'There is no open report for that conversation.')
  const rows = await Message.find({ chat: c._id }).sort({ _id: -1 }).limit(100).lean()
  await logAdmin(req.me, `Read a reported conversation about "${c.title}"`)
  res.json({ ...(await chats([c], req.me, { reports: true }))[0], messages: rows.reverse().map((m) => ({ id: String(m._id), by: String(m.by), text: m.text, at: m.createdAt, ...(m.system && { system: true }) })) })
})
r.post('/chats/:id/clear', async (req, res) => {
  const c = await Chat.findByIdAndUpdate(req.params.id, { reports: [] }, { timestamps: false }).lean()
  need(c, 404, "We can't find that conversation.")
  await logAdmin(req.me, `Closed the report on a conversation about "${c.title}"`)
  res.json({ ok: true })
})
r.delete('/reviews/:id', async (req, res) => {
  const x = await Review.findByIdAndDelete(req.params.id).lean()
  need(x, 404, "We can't find that review.")
  await rate(x.space)
  await logAdmin(req.me, `Removed a review: "${(x.text || `${x.stars} stars`).slice(0, 80)}"`)
  res.json({ ok: true })
})

// Everything below is for super admins.
r.use(bossOnly)

r.get('/team', async (_req, res) => res.json(await profiles(await User.find({ role: { $ne: 'user' } }).sort({ role: -1, name: 1 }).lean())))
r.post('/team', v.body(v.teamAdd), async (req, res) => {
  const { email, role } = req.body
  const u = await User.findOne({ email, verified: true })
  need(u, 404, 'No verified account uses that email. Ask them to sign up first.')
  need(!u._id.equals(req.me._id), 400, "You can't change your own access.")
  need(u.status === 'active', 409, `This account is ${u.status}. Restore it first.`)
  u.role = role
  await u.save()
  await logAdmin(req.me, `Made ${u.name} (${u.email}) ${ROLE[role]}`)
  res.json(await profile(u))
})

// Money: what has to be paid out, and payments someone has to decide about.
r.get('/payments', async (req, res) => {
  const mode = config.payMode
  const [out, problems, [owed], recent] = await Promise.all([
    Withdrawal.find({ mode, status: 'pending' }).sort({ _id: 1 }).limit(100).populate('user', 'name email').lean(),
    Payment.find({ mode, status: 'problem' }).sort({ _id: 1 }).limit(100).lean(),
    Wallet.aggregate([{ $match: { mode } }, { $group: { _id: null, balance: { $sum: '$balance' }, held: { $sum: '$held' } } }]),
    Payment.find({ mode, purpose: { $ne: 'topup' }, status: { $in: ['held', 'done', 'refunded'] } }).sort({ _id: -1 }).limit(30).lean(),
  ])
  const details = (w) => { try { return unlock(String(w._id), w.sealed) } catch { return null } }
  res.json({
    test: mode === 'test', balance: owed?.balance ?? 0, held: owed?.held ?? 0,
    withdrawals: out.map((w) => ({ id: String(w._id), amount: w.amount, at: w.createdAt, by: w.user?.name, email: w.user?.email, details: details(w) })),
    problems: await payments(problems, req.me), recent: await payments(recent, req.me),
  })
})
r.post('/withdrawals/:id', v.body(v.withdrawalEdit), async (req, res) => {
  const { status, reference, reason } = req.body
  const w = await tx(async (session) => {
    const x = await Withdrawal.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, status === 'paid' ? { status, reference, sealed: null } : { status, reason, sealed: null }, { session, returnDocument: 'after' }).lean()
    need(x, 409, 'This withdrawal was already dealt with.')
    if (status === 'rejected') await giveBack(session, x)
    return x
  })
  await notify(w.user, 'campus', status === 'paid' ? `₹${w.amount} was sent to ${w.to}. Reference: ${reference}` : `Your withdrawal of ₹${w.amount} was not sent: ${reason}. The money is back in your wallet.`, '/account/wallet', { always: true })
  await logAdmin(req.me, `${status === 'paid' ? 'Paid' : 'Rejected'} a withdrawal of ₹${w.amount} (${status === 'paid' ? reference : reason})`)
  res.json({ ok: true })
})
r.post('/payments/:id', v.body(v.paymentEdit), async (req, res) => {
  const p = await Payment.findById(req.params.id).lean()
  need(p, 404, "We can't find that payment.")
  if (req.body.action === 'refund') await refund(p)
  else need(await release(p, ['held', 'problem']), 409, 'This payment is already finished.')
  await logAdmin(req.me, `${req.body.action === 'refund' ? 'Refunded' : 'Released'} ₹${p.amount} for "${p.title}"`)
  res.json({ ok: true })
})

const PARTS = { announcement: 'the site notice', support: 'the support contact', signupsOpen: 'sign-ups', approval: 'listing approval', productCategories: 'item categories', spaceCategories: 'space categories', amenities: 'amenities' }
/** Gives new categories a permanent id and refuses to drop one that listings still use. */
async function settle(next, old, Model) {
  const known = new Set(old.map((c) => c.value))
  const kept = new Set(next.map((c) => c.value).filter((x) => known.has(x)))
  const gone = [...known].filter((x) => !kept.has(x))
  const used = gone.length && (await Model.findOne({ category: { $in: gone } }, 'category').lean())
  need(!used, 409, `"${old.find((c) => c.value === used?.category)?.label}" still has listings. Hide it instead of removing it.`)
  const taken = new Set(kept)
  return next.map((c) => {
    if (kept.has(c.value)) return c
    let value = slug(c.label) || 'category'
    while (taken.has(value)) value = `${value}-${randomUUID().slice(0, 4)}`
    taken.add(value)
    return { ...c, value }
  })
}
r.get('/settings', async (_req, res) => res.json(await getSettings()))
r.patch('/settings', v.edits(v.settings), async (req, res) => {
  const old = await getSettings()
  const next = { ...req.body }
  if (next.productCategories) next.productCategories = await settle(next.productCategories, old.productCategories, Product)
  if (next.spaceCategories) next.spaceCategories = await settle(next.spaceCategories, old.spaceCategories, Space)
  const saved = await saveSettings(next)
  for (const k of Object.keys(next)) await logAdmin(req.me, k === 'signupsOpen' ? `${next[k] ? 'Opened' : 'Paused'} sign-ups` : `Changed ${PARTS[k]}`)
  res.json(saved)
})

// Shows whether each service is set up. Keys themselves are never sent to the browser.
const system = () => ({
  database: { ok: mongoose.connection.readyState === 1, local: ['127.0.0.1', 'localhost'].includes(mongoose.connection.host) },
  ...serviceInfo(),
})
r.get('/system', (_req, res) => res.json(system()))

// New keys are tried out first and saved only if they work.
r.post('/services/email', v.body(v.emailService), serviceLimit, async (req, res) => {
  const { password, from, name } = req.body
  await checkPassword(req, password)
  const key = req.body.key || config.brevoKey
  need(key, 422, 'Enter the API key.')
  const next = { key, from: { email: from, name } }
  try { await send(req.me.email, 'LookBuy test email', 'Email is working. You can ignore this message.', undefined, next) } catch {
    throw new HttpError(422, 'Brevo refused the test email. Check the API key and that the sender is verified in Brevo.')
  }
  await saveService('email', next)
  await logAdmin(req.me, `Changed the email service. Codes are sent from ${from}`)
  res.json(system())
})
r.post('/services/storage', v.body(v.storageService), serviceLimit, async (req, res) => {
  const { password, account, bucket, publicUrl } = req.body
  await checkPassword(req, password)
  const next = { account, key: req.body.key || config.r2.key, secret: req.body.secret || config.r2.secret, bucket, publicUrl }
  need(next.key && next.secret, 422, 'Enter both R2 keys.')
  await testStorage(next)
  await saveService('storage', next)
  await logAdmin(req.me, `Changed the storage service. Uploads go to the bucket ${bucket}`)
  res.json(system())
})
r.post('/services/payments', v.body(v.paymentService), serviceLimit, async (req, res) => {
  const { password, key, topups } = req.body
  await checkPassword(req, password)
  const old = config.razorpay
  // A secret belongs to one key ID, so it is only kept while that stays the same.
  const next = { key, secret: req.body.secret || (key === old.key ? old.secret : ''), webhook: req.body.webhook || (key === old.key ? old.webhook : '') || undefined, topups }
  need(next.secret, 422, 'Enter the key secret.')
  try { await testKeys(next) } catch { throw new HttpError(422, 'Razorpay refused these keys. Copy the key ID and secret again.') }
  await saveService('payments', next)
  await logAdmin(req.me, `Changed the Razorpay keys (${config.payMode} mode, adding money ${topups ? 'on' : 'off'})`)
  res.json(system())
})
for (const id of SERVICES) {
  r.post(`/services/${id}/remove`, v.body(v.serviceRemove), serviceLimit, async (req, res) => {
    await checkPassword(req, req.body.password)
    await removeService(id)
    await logAdmin(req.me, `Removed the saved ${id} keys`)
    res.json(system())
  })
}
r.post('/system/test-email', async (req, res) => {
  need(config.brevoKey, 409, 'Email is not set up yet.')
  await send(req.me.email, 'LookBuy test email', 'Email is working. You can ignore this message.')
  res.json({ ok: true })
})
r.post('/system/test-storage', async (_req, res) => {
  need(config.hasR2, 409, 'Storage is not set up yet.')
  await testStorage()
  res.json({ ok: true })
})
export default r
