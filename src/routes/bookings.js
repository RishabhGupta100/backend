import { Router } from 'express'
import mongoose from 'mongoose'
import { config } from '../config.js'
import { HttpError, need } from '../lib/http.js'
import { logAdmin } from '../lib/log.js'
import { refundIn, tellRefund, tx } from '../lib/pay.js'
import { rate } from '../lib/rate.js'
import { addDays, isRealDate, nowIn, weekday } from '../lib/time.js'
import { notify } from '../lib/live.js'
import { bookings as view, isOver } from '../lib/views.js'
import { isAdmin, signedIn } from '../middleware/auth.js'
import { writeLimit } from '../middleware/limits.js'
import * as v from '../middleware/validate.js'
import { Booking, Payment, Review, Space } from '../models/index.js'

const r = Router()
r.param('id', v.objectId)
r.use(signedIn)

const AHEAD = 90
/** Matches confirmed bookings that overlap `b`. */
const clash = (b) => ({
  space: b.space, status: 'confirmed', date: { $lte: b.lastDate }, lastDate: { $gte: b.date },
  ...(b.mode === 'hourly' && { $or: [{ mode: 'daily' }, { startHour: { $lt: b.endHour }, endHour: { $gt: b.startHour } }] }),
})
const show = async (id, me) => (await view([await Booking.findById(id).populate('space').lean()], me))[0]

r.post('/', writeLimit, v.body(v.booking), async (req, res) => {
  const { space: id, mode, date, guests, note } = req.body
  const s = await Space.findOne({ _id: id, status: 'approved', hidden: false }).lean()
  need(s, 404, "This space isn't available.")
  need(String(s.owner) !== String(req.me._id), 400, 'This is your own space.')
  need(guests <= s.capacity, 422, `This space fits up to ${s.capacity} people.`)
  const now = nowIn()
  need(isRealDate(date) && date >= now.date && date <= addDays(now.date, AHEAD), 422, `Pick a date in the next ${AHEAD} days.`)

  let row
  if (mode === 'daily') {
    const days = req.body.days ?? 1
    need(s.dailyPrice, 422, "This space can't be booked by the day.")
    need(date > now.date, 422, 'Whole days start from tomorrow.')
    const all = [...Array(days)].map((_, i) => addDays(date, i))
    need(all.every((d) => s.openDays.includes(weekday(d))), 422, 'The space is closed on one of those days.')
    row = { days, lastDate: all.at(-1), total: s.dailyPrice * days }
  } else {
    const { startHour, endHour } = req.body
    need(s.hourlyPrice, 422, "This space can't be booked by the hour.")
    need(startHour != null && endHour != null && endHour > startHour, 422, 'Pick a start and an end time.')
    need(s.openDays.includes(weekday(date)) && startHour >= s.openHour && endHour <= s.closeHour, 422, 'The space is closed at that time.')
    need(date > now.date || startHour > now.hour, 422, 'That time has already passed.')
    row = { days: 0, startHour, endHour, lastDate: date, total: s.hourlyPrice * (endHour - startHour) }
  }
  Object.assign(row, { space: s._id, spaceTitle: s.title, host: s.owner, guest: req.me._id, mode, date, guests, note })
  need(!(await Booking.exists(clash(row))), 409, 'Someone just booked that time. Pick another slot.')
  need((await Booking.countDocuments({ guest: req.me._id, space: s._id, status: 'pending' })) < 5, 429, 'You already have 5 open requests for this space. Wait for a reply first.')
  const b = await Booking.create(row)
  await notify(s.owner, 'spaces', `${req.me.name} asked to book "${s.title}".`, '/account/requests')
  res.status(201).json(await show(b._id, req.me))
})

const list = (who) => async (req, res) => res.json(await view(await Booking.find({ [who]: req.me._id }).sort({ createdAt: -1 }).limit(200).populate('space').lean(), req.me))
r.get('/mine', list('guest'))
r.get('/requests', list('host'))

r.patch('/:id', writeLimit, v.body(v.bookingStatus), async (req, res) => {
  const { status } = req.body
  const b = await Booking.findById(req.params.id).lean()
  need(b, 404, "We can't find that booking.")
  const is = (who) => String(b[who]) === String(req.me._id)
  need(status === 'cancelled' ? is('guest') || is('host') || isAdmin(req.me) : is('host'), 403, "You can't change this booking.")
  const from = status === 'cancelled' ? ['pending', 'confirmed'] : ['pending']
  const move = async (session) => {
    const done = await Booking.findOneAndUpdate({ _id: b._id, status: { $in: from } }, { status }, { session, returnDocument: 'after' }).lean()
    need(done, 409, 'This booking was already answered. Refresh to see it.')
    return done
  }
  if (status === 'confirmed') {
    need(b.date >= nowIn().date, 409, 'This date has already passed.')
    // Both confirmations write to the same space, so the database runs them one after the other.
    await mongoose.connection.transaction(async (session) => {
      const lock = await Space.updateOne({ _id: b.space }, { $inc: { bookingLock: 1 } }, { session, timestamps: false })
      need(lock.matchedCount, 404, "This space isn't available.")
      need(!(await Booking.exists(clash(b)).session(session)), 409, 'This overlaps a booking you already confirmed.')
      await move(session)
    })
  } else {
    // The refund and the cancellation happen together or not at all. Whether it is paid is read here, in case that just changed.
    const p = await tx(async (session) => {
      const { paid, payment } = await move(session)
      if (!paid) return null
      const now = nowIn()
      need(!is('guest') || b.date > now.date || (b.date === now.date && b.mode === 'hourly' && b.startHour > now.hour), 409, 'This booking has started, so only the owner can cancel and refund it. If something is wrong, report it in your wallet.')
      const money = await Payment.findById(payment).session(session).lean()
      await refundIn(session, money)
      return money
    })
    if (p) await tellRefund(p)
  }
  if (!is('guest') && !is('host')) await logAdmin(req.me, `Cancelled a booking for "${b.spaceTitle}"`)
  const title = `"${b.spaceTitle}"`
  if (status === 'confirmed') await notify(b.guest, 'spaces', `Your booking for ${title} is confirmed. The address${config.hasPay ? ' and the pay button are' : ' is'} in your bookings.`, '/account/bookings')
  else if (status === 'declined') await notify(b.guest, 'spaces', `The owner declined your request for ${title}.`, '/account/bookings')
  else {
    if (!is('guest')) await notify(b.guest, 'spaces', `Your booking for ${title} was cancelled.`, '/account/bookings')
    if (!is('host')) await notify(b.host, 'spaces', `A booking for ${title} was cancelled.`, '/account/requests')
  }
  res.json(await show(b._id, req.me))
})

r.post('/:id/review', writeLimit, v.body(v.spaceReview), async (req, res) => {
  const b = await Booking.findOne({ _id: req.params.id, guest: req.me._id }).lean()
  need(b, 404, "We can't find that booking.")
  need(b.status === 'confirmed' && isOver(b, nowIn()), 409, 'You can review a space after your booking has ended.')
  const s = await Space.findById(b.space, 'owner title').lean()
  need(s, 404, "This space isn't on LookBuy any more.")
  try { await Review.create({ booking: b._id, space: b.space, by: req.me._id, ...req.body }) } catch (e) {
    if (e.code === 11000) throw new HttpError(409, 'You already reviewed this booking.')
    throw e
  }
  await Booking.updateOne({ _id: b._id }, { reviewed: true })
  await rate(b.space)
  await notify(s.owner, 'spaces', `${req.me.name} reviewed "${s.title}".`, `/spaces/${b.space}`)
  res.status(201).json(await show(b._id, req.me))
})
export default r
