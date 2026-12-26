// Money. Every change to a wallet happens inside a database transaction together with the line that explains it, so the
// lines always add up to the wallet. Amounts are whole rupees. Test and live money are kept in separate wallets.
import mongoose from 'mongoose'
import { config } from '../config.js'
import { Booking, Chat, Entry, Message, Payment, Product, Space, User, Wallet } from '../models/index.js'
import { HttpError, need } from './http.js'
import { notify, push } from './live.js'
import { paidBy } from './razorpay.js'

const HOLD_DAYS = 3
const tx = (fn) => mongoose.connection.transaction(fn)
const walletId = (user, mode) => `${user}:${mode}`
const rupees = (n) => `₹${n.toLocaleString('en-IN')}`

/** Made before a transaction starts, because creating the same row twice at once would break one. */
export async function openWallet(user, mode) {
  try { return await Wallet.findOneAndUpdate({ _id: walletId(user, mode) }, { $setOnInsert: { user, mode } }, { upsert: true, returnDocument: 'after' }).lean() } catch (e) {
    if (e.code === 11000) return Wallet.findById(walletId(user, mode)).lean()
    throw e
  }
}

/** Changes one wallet. It can never go below zero. `line` is left out when money only moves from held to free. */
async function move(session, user, mode, { balance = 0, held = 0 }, line) {
  const done = await Wallet.updateOne({ _id: walletId(user, mode), balance: { $gte: -balance }, held: { $gte: -held } }, { $inc: { balance, held } }, { session })
  need(done.modifiedCount, 409, "There isn't enough money in the wallet.")
  if (line) await Entry.create([{ user, mode, amount: balance + held, ...line }], { session })
}

const midnight = (date) => new Date(`${date}T00:00:00+05:30`).getTime()
const endOf = (b) => midnight(b.lastDate) + (b.mode === 'daily' ? 24 : b.endHour) * 3600e3

/** Finds what is being paid for and checks that this person may pay for it now. */
async function goods(me, purpose, id) {
  if (purpose === 'product') {
    const p = await Product.findOne({ _id: id, status: 'approved', hidden: false }).lean()
    need(p, 404, "This listing isn't available.")
    need(!p.sold, 409, 'This item is already sold.')
    return { listing: p._id, kind: 'products', seller: p.owner, title: p.title, amount: p.price }
  }
  const b = await Booking.findOne({ _id: id, guest: me._id }).lean()
  need(b, 404, "We can't find that booking.")
  need(!b.paid, 409, 'This booking is already paid.')
  need(b.status === 'confirmed', 409, 'You can pay after the owner confirms.')
  need(endOf(b) > Date.now(), 409, 'This booking is already over.')
  return { listing: b.space, booking: b._id, kind: 'spaces', seller: b.host, title: b.spaceTitle, amount: b.total }
}
export async function startPayment(me, purpose, id, method) {
  const g = await goods(me, purpose, id)
  need(String(g.seller) !== String(me._id), 400, 'This is your own listing.')
  const seller = await User.findById(g.seller, 'status blocked').lean()
  need(seller?.status === 'active', 409, "This person isn't on LookBuy right now.")
  need(![...me.blocked].some((x) => x.equals(g.seller)) && !seller.blocked.some((x) => x.equals(me._id)), 403, "You can't pay this person.")
  return new Payment({ user: me._id, mode: config.payMode, purpose, method, ...g })
}

/** Takes the item off sale or marks the booking paid. False if someone else was faster. */
async function reserve(p, session) {
  const done = p.purpose === 'product'
    ? await Product.updateOne({ _id: p.listing, sold: false, status: 'approved', hidden: false }, { sold: true, payment: p._id }, { session })
    : await Booking.updateOne({ _id: p.booking, status: 'confirmed', paid: false }, { paid: true, payment: p._id }, { session })
  return done.modifiedCount > 0
}

/**
 * Books a payment that has really arrived. Safe to call twice: the page, the webhook and the regular check may all
 * report the same one, and only the first counts.
 */
export async function settle(id, razorpayId) {
  const first = await Payment.findById(id).lean()
  await openWallet(first.user, first.mode)
  if (first.seller) await openWallet(first.seller, first.mode)
  const p = await tx(async (session) => {
    const paid = await Payment.findOneAndUpdate({ _id: id, status: 'created' }, { status: 'held', paidAt: new Date(), razorpayId }, { session, returnDocument: 'after' })
    if (!paid) return null
    if (paid.purpose === 'topup') {
      paid.status = 'done'
      await move(session, paid.user, paid.mode, { balance: paid.amount }, { kind: 'topup', text: 'Added money', payment: paid._id })
    } else if (await reserve(paid, session)) {
      const b = paid.booking && (await Booking.findById(paid.booking).session(session).lean())
      paid.releaseAt = new Date(b ? endOf(b) + 864e5 : Date.now() + HOLD_DAYS * 864e5)
      if (paid.method === 'wallet') await move(session, paid.user, paid.mode, { balance: -paid.amount }, { kind: 'purchase', text: paid.title, payment: paid._id })
      await move(session, paid.seller, paid.mode, { held: paid.amount }, { kind: 'sale', text: paid.title, payment: paid._id })
    } else {
      // The wallet wasn't touched yet. Razorpay money did arrive, so it goes to the payer's wallet.
      if (paid.method === 'wallet') throw new HttpError(409, 'Someone was faster. Nothing was charged.')
      paid.status = 'refunded'
      await move(session, paid.user, paid.mode, { balance: paid.amount }, { kind: 'refund', text: paid.title, payment: paid._id })
    }
    await paid.save({ session })
    return paid.toObject()
  })
  if (!p) return Payment.findById(id).lean()
  // The money is booked by now, so a hiccup while telling people must not look like a failed payment.
  try { return await tell(p) } catch (e) { console.error('Payment booked, but the news was not sent:', e.message); return p }
}
async function tell(p) {
  if (p.status === 'held') return tellSeller(p)
  if (p.status === 'refunded') await notify(p.user, sectionOf(p), `"${p.title}" was already taken, so your ${rupees(p.amount)} is in your wallet.`, '/account/wallet', { always: true })
  else push(p.user, { type: 'notification' })
  return p
}

const sectionOf = (p) => (p.kind === 'spaces' ? 'spaces' : 'campus')

/** Opens a conversation between the two, notes the payment in it, and tells the seller who paid. */
async function tellSeller(p) {
  const Model = p.kind === 'spaces' ? Space : Product
  const [l, payer] = await Promise.all([Model.findById(p.listing, 'photos').lean(), User.findById(p.user, 'name').lean()])
  const who = { listing: p.listing, guest: p.user }
  const c = await Chat.findOneAndUpdate(who, { $setOnInsert: { kind: p.kind, title: p.title, photo: l?.photos[0] ?? null, owner: p.seller } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true })
    .catch((e) => { if (e.code === 11000) return Chat.findOne(who); throw e })
  await note(c, p.user, `Paid ${rupees(p.amount)} on LookBuy`)
  await Payment.updateOne({ _id: p._id }, { chat: c._id })
  await notify(p.seller, sectionOf(p), `${payer.name} paid ${rupees(p.amount)} for "${p.title}". Message them to arrange the rest.`, `/messages/${c._id}`, { always: true })
  return { ...p, chat: c._id }
}
/** A line written by LookBuy itself. People can't write these, so "Paid" can be trusted. */
async function note(c, by, text) {
  const m = await Message.create({ chat: c._id, by, text, system: true })
  await Chat.updateOne({ _id: c._id }, { last: { text, by, at: m.createdAt }, $inc: { 'unread.owner': 1 } }, { timestamps: false })
  for (const user of [c.owner, c.guest]) push(user, { type: 'message', chat: String(c._id) })
}

const OPEN = ['held', 'problem']
/** Gives the money back to the payer's wallet, as part of a larger change. */
export async function refundIn(session, p) {
  const done = await Payment.updateOne({ _id: p._id, status: { $in: OPEN } }, { status: 'refunded' }, { session })
  need(done.modifiedCount, 409, 'This payment is already finished, so it can\'t be refunded here.')
  await move(session, p.seller, p.mode, { held: -p.amount }, { kind: 'sale', text: `Refunded: ${p.title}`, payment: p._id })
  await move(session, p.user, p.mode, { balance: p.amount }, { kind: 'refund', text: p.title, payment: p._id })
  if (p.purpose === 'product') await Product.updateOne({ _id: p.listing, payment: p._id }, { sold: false, payment: null }, { session })
}
export const tellRefund = (p) => notify(p.user, sectionOf(p), `${rupees(p.amount)} for "${p.title}" is back in your wallet.`, '/account/wallet', { always: true })
export async function refund(p) {
  await tx(async (session) => {
    await refundIn(session, p)
    if (p.booking) await Booking.updateOne({ _id: p.booking, status: 'confirmed' }, { status: 'cancelled' }, { session })
  })
  await tellRefund(p)
}
/** Cancels bookings and returns what was paid for them. */
export async function cancelBookings(rows) {
  for (const b of rows) {
    const p = b.payment && (await Payment.findOne({ _id: b.payment, status: { $in: OPEN } }).lean())
    if (p) await refund(p)
    else await Booking.updateOne({ _id: b._id, status: { $in: ['pending', 'confirmed'] } }, { status: 'cancelled' })
  }
}

/** Makes held money free to use. `from` says which states count, so a reported payment is never released by the clock. */
export async function release(p, from = ['held']) {
  const ok = await tx(async (session) => {
    const done = await Payment.updateOne({ _id: p._id, status: { $in: from } }, { status: 'done' }, { session })
    if (done.modifiedCount) await move(session, p.seller, p.mode, { held: -p.amount, balance: p.amount })
    return done.modifiedCount > 0
  })
  if (ok) await notify(p.seller, sectionOf(p), `${rupees(p.amount)} for "${p.title}" is ready to use or withdraw.`, '/account/wallet')
  return ok
}

export async function withdraw(user, mode, amount, save) {
  await openWallet(user, mode)
  return tx(async (session) => {
    const w = await save(session)
    await move(session, user, mode, { balance: -amount }, { kind: 'withdrawal', text: `To ${w.to}`, withdrawal: w._id })
    return w
  })
}
export const giveBack = (session, w) => move(session, w.user, w.mode, { balance: w.amount }, { kind: 'withdrawal', text: `Returned: ${w.to}`, withdrawal: w._id })
export { tx }

/** Runs every few minutes: frees money whose waiting time is over and finds payments whose page was closed too early. */
export async function checkPayments() {
  const each = async (rows, fn) => { for (const p of rows) await fn(p).catch((e) => console.error('Payment check failed:', String(p._id), e.message)) }
  await each(await Payment.find({ status: 'held', releaseAt: { $lte: new Date() } }).limit(200).lean(), (p) => release(p))
  if (!config.hasPay) return
  const ago = (min) => new Date(Date.now() - min * 60e3)
  const lost = await Payment.find({ status: 'created', method: 'razorpay', mode: config.payMode, createdAt: { $lte: ago(3), $gte: ago(2 * 1440) } }).sort({ _id: -1 }).limit(50).lean()
  await each(lost, async (p) => { const got = await paidBy(p.order, p.amount); if (got) await settle(p._id, got) })
}
