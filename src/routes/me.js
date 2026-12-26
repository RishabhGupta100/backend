import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'
import { Router } from 'express'
import { config } from '../config.js'
import { need } from '../lib/http.js'
import { closeStreams, notify, openStream } from '../lib/live.js'
import { release } from '../lib/storage.js'
import { nowIn } from '../lib/time.js'
import { signToken } from '../lib/tokens.js'
import { checkPassword } from '../lib/password.js'
import { listings } from '../lib/views.js'
import { signedIn } from '../middleware/auth.js'
import { passwordLimit, writeLimit } from '../middleware/limits.js'
import * as v from '../middleware/validate.js'
import { Booking, Chat, Payment, Wallet, Withdrawal, Notification, Product, Review, Space, User } from '../models/index.js'

const r = Router()
r.use(signedIn)

r.get('/listings', async (req, res) => {
  const own = async (kind, Model) => listings(kind, await Model.find({ owner: req.me._id }).sort({ createdAt: -1 }).limit(200).lean(), req.me)
  const [products, spaces] = await Promise.all([own('products', Product), own('spaces', Space)])
  res.json({ products, spaces })
})
r.get('/events', openStream)

// Badges for both sections, so each can also mention that the other has something new.
r.get('/counts', async (req, res) => {
  const me = req.me._id
  const unread = async (kind) => Chat.countDocuments({ kind, $or: [{ owner: me, 'unread.owner': { $gt: 0 } }, { guest: me, 'unread.guest': { $gt: 0 } }] })
  const news = async (section) => Notification.countDocuments({ user: me, section, read: false })
  const [a, b, c, d, requests] = await Promise.all([unread('products'), unread('spaces'), news('campus'), news('spaces'), Booking.countDocuments({ host: me, status: 'pending', date: { $gte: nowIn().date } })])
  const wallet = await Wallet.findById(`${me}:${config.payMode}`).lean()
  res.json({ campus: { messages: a, notifications: c }, spaces: { messages: b, notifications: d, requests }, wallet: config.hasPay || !!(wallet?.balance || wallet?.held) })
})
r.get('/notifications', v.query(v.chatList), async (req, res) => {
  const f = { user: req.me._id, section: req.q.section }
  const [rows, total] = await Promise.all([Notification.find(f).sort({ _id: -1 }).limit(req.q.limit).lean(), Notification.countDocuments(f)])
  res.json({ items: rows.map((n) => ({ id: String(n._id), text: n.text, link: n.link, read: n.read, at: n.createdAt })), total })
})
r.post('/notifications/read', v.body(v.section), async (req, res) => {
  await Notification.updateMany({ user: req.me._id, section: req.body.section, read: false }, { read: true })
  res.json({ ok: true })
})

r.get('/saved', (req, res) => res.json({ products: req.me.saved.products.map(String), spaces: req.me.saved.spaces.map(String) }))
r.put('/saved', writeLimit, v.body(v.saved), async (req, res) => {
  await User.updateOne({ _id: req.me._id }, { saved: req.body }, { timestamps: false })
  res.json(req.body)
})

r.post('/password', passwordLimit, v.body(v.auth.change), async (req, res) => {
  await checkPassword(req, req.body.current, "Your current password isn't right.")
  req.me.passwordHash = await bcrypt.hash(req.body.password, 10)
  req.me.tokenVersion += 1 // signs out every other device
  await req.me.save()
  closeStreams(req.me._id)
  res.json({ token: signToken(req.me) })
})

/**
 * Removes the person: listings, files, contact details and login. Past bookings and messages stay for the
 * other side, under the name "Deleted user".
 */
r.post('/delete', passwordLimit, v.body(v.confirmDelete), async (req, res) => {
  const { me } = req
  need(me.email !== config.superAdminEmail, 400, 'This is the owner account set in SUPER_ADMIN_EMAIL, so it can\'t be deleted here.')
  await checkPassword(req, req.body.password)
  const [money, unfinished, onTheWay] = await Promise.all([
    Wallet.exists({ user: me._id, mode: 'live', $or: [{ balance: { $gt: 0 } }, { held: { $gt: 0 } }] }),
    Payment.exists({ $or: [{ user: me._id }, { seller: me._id }], status: { $in: ['held', 'problem'] } }), Withdrawal.exists({ user: me._id, status: 'pending' }),
  ])
  need(!money && !unfinished && !onTheWay, 409, 'There is still money in your wallet or a payment on the way. Withdraw it or finish the payment first.')
  const [products, spaces] = await Promise.all([Product.find({ owner: me._id }).lean(), Space.find({ owner: me._id }).lean()])
  const open = await Booking.find({ $or: [{ host: me._id }, { guest: me._id }], status: { $in: ['pending', 'confirmed'] }, lastDate: { $gte: nowIn().date } }).lean()
  // Locked first, so nothing new can appear while the rest is being removed.
  const id = String(me._id)
  await User.updateOne({ _id: id }, {
    $set: { name: 'Deleted user', email: `deleted-${id}@deleted.invalid`, phone: '-', university: null, role: 'user', status: 'deleted', emails: false, blocked: [], saved: { products: [], spaces: [] }, passwordHash: await bcrypt.hash(randomBytes(24).toString('hex'), 10) },
    $inc: { tokenVersion: 1 },
  })
  closeStreams(id)
  await Promise.all([
    Review.deleteMany({ space: { $in: spaces.map((s) => s._id) } }), Product.deleteMany({ owner: id }), Space.deleteMany({ owner: id }), Notification.deleteMany({ user: id }),
    Booking.updateMany({ _id: { $in: open.map((b) => b._id) } }, { status: 'cancelled' }), Booking.updateMany({ guest: id }, { note: '' }),
  ])
  await release([...products, ...spaces].flatMap((l) => [...l.photos, l.video]).filter(Boolean))
  for (const b of open) {
    const host = String(b.host) === id
    await notify(host ? b.guest : b.host, 'spaces', `A booking for "${b.spaceTitle}" was cancelled because the ${host ? 'owner' : 'guest'} left LookBuy.`, host ? '/account/bookings' : '/account/requests')
  }
  res.json({ ok: true })
})
export default r
