import { Router } from 'express'
import { need } from '../lib/http.js'
import { emailUser, isOnline, push } from '../lib/live.js'
import { chats as view } from '../lib/views.js'
import { signedIn } from '../middleware/auth.js'
import { messageLimit, newChatLimit, writeLimit } from '../middleware/limits.js'
import * as v from '../middleware/validate.js'
import { Booking, Chat, Message, Product, Space, User } from '../models/index.js'

const r = Router()
r.param('id', v.objectId)
r.use(signedIn)

const same = (a, b) => String(a) === String(b)
const sideOf = (c, me) => (same(c.owner, me._id) ? 'owner' : 'guest')
const PAGE = 40
const line = (m) => ({ id: String(m._id), by: String(m.by), text: m.text, at: m.createdAt, ...(m.system && { system: true }) })

const mine = async (req) => {
  const c = await Chat.findOne({ _id: req.params.id, $or: [{ owner: req.me._id }, { guest: req.me._id }] }).lean()
  need(c, 404, "We can't find that conversation.")
  return c
}
/** Both people must be active and neither may have blocked the other. */
async function canTalk(me, otherId) {
  const other = await User.findById(otherId, 'status blocked name').lean()
  need(other?.status === 'active', 403, "This person isn't on LookBuy right now.")
  need(!me.blocked.some((x) => same(x, otherId)), 403, 'You blocked this person. Unblock them to write.')
  need(!other.blocked.some((x) => same(x, me._id)), 403, "You can't message this person.")
}
async function post(c, me, text) {
  const to = sideOf(c, me) === 'owner' ? 'guest' : 'owner'
  await canTalk(me, c[to])
  const m = await Message.create({ chat: c._id, by: me._id, text })
  const before = await Chat.findByIdAndUpdate(c._id, { last: { text, by: me._id, at: m.createdAt }, $inc: { [`unread.${to}`]: 1 } }, { timestamps: false }).lean()
  push(c[to], { type: 'message', chat: String(c._id) })
  push(me._id, { type: 'message', chat: String(c._id) }) // their other tabs
  // One email per unread stretch, and only if they don't have LookBuy open.
  if (!before.unread[to] && !isOnline(c[to])) emailUser(c[to], `New message about "${c.title}"`, `${me.name} wrote to you about "${c.title}".`, `/messages/${c._id}`)
  return line(m)
}

r.get('/', v.query(v.chatList), async (req, res) => {
  const f = { kind: req.q.section === 'spaces' ? 'spaces' : 'products', $or: [{ owner: req.me._id }, { guest: req.me._id }] }
  const [docs, total] = await Promise.all([Chat.find(f).sort({ 'last.at': -1 }).limit(req.q.limit).lean(), Chat.countDocuments(f)])
  res.json({ items: await view(docs, req.me), total })
})

// Starts a conversation about a listing, or carries on the one that exists.
r.post('/', writeLimit, v.body(v.chatStart), async (req, res) => {
  const { kind, listing: id, text, guest: guestId } = req.body
  const l = await (kind === 'spaces' ? Space : Product).findOne({ _id: id }).lean()
  need(l, 404, "This listing isn't available.")
  const owns = same(l.owner, req.me._id)
  if (owns) {
    // An owner can't write to strangers, only to people who asked to book.
    need(kind === 'spaces' && guestId && (await Booking.exists({ space: l._id, guest: guestId })), 400, 'This is your own listing.')
  }
  const guest = owns ? guestId : req.me._id
  let c = await Chat.findOne({ listing: l._id, guest }).lean()
  if (!c) {
    const booked = kind === 'spaces' && (await Booking.exists({ space: l._id, guest }))
    need(owns || booked || (l.status === 'approved' && !l.hidden), 404, "This listing isn't available.")
    await canTalk(req.me, owns ? guest : l.owner)
    await new Promise((ok, no) => newChatLimit(req, res, (e) => (e ? no(e) : ok())))
    c = await Chat.findOneAndUpdate({ listing: l._id, guest }, { $setOnInsert: { kind, title: l.title, photo: l.photos[0] ?? null, owner: l.owner } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true })
      .catch((e) => { if (e.code === 11000) return Chat.findOne({ listing: l._id, guest }); throw e })
    c = c.toObject()
  }
  await post(c, req.me, text)
  res.status(201).json({ id: String(c._id) })
})

r.get('/:id', v.query(v.chatPage), async (req, res) => {
  const c = await mine(req)
  const rows = await Message.find({ chat: c._id, ...(req.q.before && { _id: { $lt: req.q.before } }) }).sort({ _id: -1 }).limit(PAGE + 1).lean()
  res.json({ ...(await view([c], req.me))[0], messages: rows.slice(0, PAGE).reverse().map(line), more: rows.length > PAGE })
})
r.post('/:id/messages', messageLimit, v.body(v.chatText), async (req, res) => res.status(201).json(await post(await mine(req), req.me, req.body.text)))
r.post('/:id/read', async (req, res) => {
  const c = await mine(req)
  const side = sideOf(c, req.me)
  if (c.unread[side]) {
    await Chat.updateOne({ _id: c._id }, { [`unread.${side}`]: 0 }, { timestamps: false })
    push(req.me._id, { type: 'read', chat: String(c._id) })
    push(c[side === 'owner' ? 'guest' : 'owner'], { type: 'read', chat: String(c._id) })
  }
  res.json({ ok: true })
})
r.post('/:id/block', writeLimit, v.body(v.chatBlock), async (req, res) => {
  const c = await mine(req)
  const other = c[sideOf(c, req.me) === 'owner' ? 'guest' : 'owner']
  await User.updateOne({ _id: req.me._id }, req.body.blocked ? { $addToSet: { blocked: other } } : { $pull: { blocked: other } })
  res.json({ ok: true })
})
r.post('/:id/report', writeLimit, v.body(v.report), async (req, res) => {
  const c = await mine(req)
  await Chat.updateOne({ _id: c._id, 'reports.by': { $ne: req.me._id } }, { $push: { reports: { reason: req.body.reason, by: req.me._id } } }, { timestamps: false })
  res.json({ ok: true })
})
export default r
