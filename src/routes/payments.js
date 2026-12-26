import { Router } from 'express'
import { config } from '../config.js'
import { need } from '../lib/http.js'
import { notify } from '../lib/live.js'
import { checkPassword } from '../lib/password.js'
import { openWallet, refund, release, settle, startPayment, withdraw } from '../lib/pay.js'
import { createOrder, paidBy, signedCheckout, signedWebhook } from '../lib/razorpay.js'
import { lock } from '../lib/seal.js'
import { payments as view } from '../lib/views.js'
import { signedIn } from '../middleware/auth.js'
import { passwordLimit, writeLimit } from '../middleware/limits.js'
import * as v from '../middleware/validate.js'
import { Entry, Payment, Withdrawal } from '../models/index.js'

const r = Router()
r.param('id', v.objectId)
r.use(signedIn)
const open = (_req, _res, next) => { need(config.hasPay, 409, "Payments on LookBuy aren't switched on yet."); next() }

/** Makes the order at Razorpay and hands the page what it needs to open the payment window. */
async function begin(res, req, p) {
  const order = await createOrder(String(p._id), p.amount)
  p.order = order.id
  await p.save()
  res.status(201).json({ id: String(p._id), order: order.id, key: config.razorpay.key, amount: p.amount, title: p.title, buyer: { name: req.me.name, email: req.me.email, contact: req.me.phone.replace(/\s/g, '') } })
}

r.post('/', open, writeLimit, v.body(v.payStart), async (req, res) => {
  const p = await startPayment(req.me, req.body.purpose, req.body.id, req.body.method)
  if (p.method === 'razorpay') return begin(res, req, p)
  const w = await openWallet(req.me._id, p.mode)
  need(w.balance >= p.amount, 409, "There isn't enough money in your wallet.")
  await p.save()
  try {
    const done = await settle(p._id)
    res.status(201).json({ id: String(p._id), done: true, chat: done.chat ? String(done.chat) : null })
  } catch (e) { await Payment.deleteOne({ _id: p._id, status: 'created' }); throw e }
})
r.post('/topup', open, writeLimit, v.body(v.topup), async (req, res) => {
  need(config.razorpay.topups || config.payMode === 'test', 409, "Adding money isn't switched on.")
  await begin(res, req, new Payment({ user: req.me._id, mode: config.payMode, purpose: 'topup', method: 'razorpay', title: 'Add money to your LookBuy wallet', amount: req.body.amount }))
})
/** The page reports a payment. The signature proves it came from Razorpay, which is then asked directly as well. */
r.post('/:id/verify', open, writeLimit, v.body(v.payVerify), async (req, res) => {
  const p = await Payment.findOne({ _id: req.params.id, user: req.me._id, method: 'razorpay' }).lean()
  need(p, 404, "We can't find that payment.")
  need(signedCheckout(p.order, req.body.payment, req.body.signature), 400, "We couldn't confirm this payment.")
  const got = p.status === 'created' ? await paidBy(p.order, p.amount) : p.razorpayId
  need(got, 409, 'The bank is still confirming your payment. It will show up here in a few minutes.')
  const done = await settle(p._id, got)
  res.json({ status: done.status, chat: done.chat ? String(done.chat) : null })
})

const mine = async (req, side) => {
  const p = await Payment.findOne({ _id: req.params.id, [side]: req.me._id, purpose: { $ne: 'topup' } }).lean()
  need(p, 404, "We can't find that payment.")
  return p
}
const show = async (id, me) => (await view([await Payment.findById(id).lean()], me))[0]
r.post('/:id/received', writeLimit, async (req, res) => {
  const p = await mine(req, 'user')
  need(await release(p, ['held', 'problem']), 409, 'This payment is already finished.')
  res.json(await show(p._id, req.me))
})
r.post('/:id/problem', writeLimit, v.body(v.report), async (req, res) => {
  const p = await mine(req, 'user')
  const done = await Payment.updateOne({ _id: p._id, status: 'held' }, { status: 'problem', problem: req.body.reason })
  need(done.modifiedCount, 409, 'This payment is already finished.')
  await notify(p.seller, p.kind === 'spaces' ? 'spaces' : 'campus', `${req.me.name} reported a problem with "${p.title}": ${req.body.reason}. The money stays on hold until it is sorted out.`, p.chat ? `/messages/${p.chat}` : '/account/wallet', { always: true })
  res.json(await show(p._id, req.me))
})
r.post('/:id/refund', writeLimit, async (req, res) => {
  const p = await mine(req, 'seller')
  await refund(p)
  res.json(await show(p._id, req.me))
})

r.get('/wallet', v.query(v.adminBookings), async (req, res) => {
  const mode = config.payMode
  const me = req.me._id
  const [w, sales, entries, total, out] = await Promise.all([
    openWallet(me, mode),
    Payment.find({ mode, status: { $in: ['held', 'problem'] }, $or: [{ user: me }, { seller: me }] }).sort({ _id: -1 }).limit(100).lean(),
    Entry.find({ user: me, mode }).sort({ _id: -1 }).limit(req.q.limit).lean(), Entry.countDocuments({ user: me, mode }),
    Withdrawal.find({ user: me, mode, status: 'pending' }).sort({ _id: -1 }).lean(),
  ])
  res.json({
    balance: w.balance, held: w.held, on: config.hasPay, test: mode === 'test', canAdd: config.hasPay && (!!config.razorpay.topups || mode === 'test'),
    open: await view(sales, req.me), withdrawals: out.map((x) => ({ id: String(x._id), amount: x.amount, to: x.to, at: x.createdAt })),
    items: entries.map((e) => ({ id: String(e._id), kind: e.kind, text: e.text, amount: e.amount, at: e.createdAt })), total,
  })
})
r.post('/wallet/withdraw', writeLimit, v.body(v.withdraw), passwordLimit, async (req, res) => {
  const { amount, password, ...to } = req.body
  await checkPassword(req, password)
  const mode = config.payMode
  need((await Withdrawal.countDocuments({ user: req.me._id, mode, status: 'pending' })) < 3, 409, 'You already have 3 withdrawals on the way. Wait for one to finish.')
  await withdraw(req.me._id, mode, amount, async (session) => {
    const w = new Withdrawal({ user: req.me._id, mode, amount, to: to.upi ? to.upi.replace(/^(.{2}).*(@.*)$/, '$1•••$2') : `account ending ${to.account.slice(-4)}` })
    w.sealed = lock(String(w._id), to)
    return w.save({ session })
  })
  res.status(201).json({ ok: true })
})
export default r

/** Razorpay calls this by itself, so a payment counts even if the payer closed the page. Needs the unparsed body. */
export async function webhook(req, res) {
  if (!Buffer.isBuffer(req.body) || !signedWebhook(req.body, req.get('x-razorpay-signature'))) return res.status(400).json({ message: 'Bad signature.' })
  const { event, payload } = JSON.parse(req.body.toString('utf8'))
  if (event === 'order.paid' || event === 'payment.captured') {
    const got = payload?.payment?.entity
    const p = got?.order_id && (await Payment.findOne({ order: String(got.order_id), status: 'created' }).lean())
    if (p && got.status === 'captured' && got.amount === p.amount * 100 && got.currency === 'INR') await settle(p._id, String(got.id))
  }
  res.json({ ok: true })
}
