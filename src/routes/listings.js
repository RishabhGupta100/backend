import { Router } from 'express'
import { need } from '../lib/http.js'
import { logAdmin } from '../lib/log.js'
import { getSettings } from '../lib/settings.js'
import { nowIn } from '../lib/time.js'
import { notify } from '../lib/live.js'
import { cancelBookings } from '../lib/pay.js'
import { claim, release } from '../lib/storage.js'
import { listing, listings } from '../lib/views.js'
import { isAdmin, signedIn } from '../middleware/auth.js'
import { writeLimit } from '../middleware/limits.js'
import * as v from '../middleware/validate.js'
import { Booking, Payment, Product, Review, Space, University, User } from '../models/index.js'
import { notifyCampusAlerts } from './universities.js'

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const contains = (q) => new RegExp(escape(q), 'i')

const filters = {
  products(q) {
    const f = { sold: false }
    if (q.university) f.university = q.university
    if (q.condition) f.condition = { $in: q.condition }
    return [f, 'price', ['title', 'description']]
  },
  spaces(q) {
    const f = {}
    if (q.city) f.city = q.city
    if (q.near) {
      const terms = q.near.split(',').map((t) => t.trim()).filter((t) => t.length >= 2)
      if (terms.length) f.$and = [...(f.$and ?? []), { $or: terms.flatMap((t) => [{ city: contains(t) }, { area: contains(t) }]) }]
    }
    if (q.amenities) f.amenities = { $all: q.amenities }
    if (q.capacity) f.capacity = { $gte: q.capacity }
    if (q.mode) f[`${q.mode}Price`] = { $ne: null }
    return [f, q.mode ? `${q.mode}Price` : 'basePrice', ['title', 'description', 'area', 'city']]
  },
}

export default function listingRoutes(kind) {
  const r = Router()
  const space = kind === 'spaces'
  const Model = space ? Space : Product
  const what = space ? 'space' : 'item'
  r.param('id', v.objectId)

  r.get('/', v.query(v.browse), async (req, res) => {
    const { q } = req
    const [f, price, searched] = filters[kind](q)
    Object.assign(f, { status: 'approved', hidden: false })
    if (q.category) f.category = q.category
    if (q.min || q.max) f[price] = { ...f[price], ...(q.min && { $gte: q.min }), ...(q.max && { $lte: q.max }) }
    if (q.q) f.$or = searched.map((k) => ({ [k]: contains(q.q) }))
    if (q.ids !== undefined) f._id = { $in: q.ids.split(',').filter((id) => /^[a-f\d]{24}$/i.test(id)).slice(0, 480) }
    if (q.university && !space && !(await University.exists({ _id: q.university, active: true }))) return res.json({ items: [], total: 0 })
    const sort = q.sort === 'low' ? { [price]: 1, _id: -1 } : q.sort === 'high' ? { [price]: -1, _id: -1 } : { createdAt: -1, _id: -1 }
    const [docs, total] = await Promise.all([Model.find(f).sort(sort).limit(q.limit).lean(), Model.countDocuments(f)])
    res.json({ items: await listings(kind, docs, req.me), total })
  })

  if (space) {
    r.get('/cities', async (_req, res) => res.json((await Space.distinct('city', { status: 'approved', hidden: false })).sort()))
    r.get('/:id/reviews', v.query(v.uniSearch), async (req, res) => {
      const f = { space: req.params.id }
      const [rows, total] = await Promise.all([Review.find(f).sort({ _id: -1 }).limit(req.q.limit).populate('by', 'name').lean(), Review.countDocuments(f)])
      res.json({ items: rows.map((x) => ({ id: String(x._id), stars: x.stars, text: x.text, at: x.createdAt, by: x.by?.name ?? 'Deleted user' })), total })
    })
    r.get('/:id/availability', async (req, res) => {
      res.json(await Booking.find({ space: req.params.id, status: 'confirmed', lastDate: { $gte: nowIn().date } }, '-_id mode date days startHour endHour').lean())
    })
  } else {
    r.get('/:id/contact', signedIn, writeLimit, async (req, res) => {
      const p = await Product.findOne({ _id: req.params.id, status: 'approved', hidden: false }).lean()
      need(p, 404, "This listing isn't available.")
      const u = await User.findById(p.owner, 'name phone email').lean()
      res.json({ name: u.name, phone: u.phone, email: u.email })
    })
  }

  r.get('/:id', async (req, res) => {
    const l = await Model.findById(req.params.id).lean()
    need(l && ((l.status === 'approved' && !l.hidden) || String(l.owner) === String(req.me?._id) || isAdmin(req.me)), 404, "This listing isn't available.")
    res.json(await listing(kind, l, req.me))
  })

  const prepare = async (data, old) => {
    if (data.category && data.category !== old?.category) {
      const all = (await getSettings())[space ? 'spaceCategories' : 'productCategories']
      need(all.some((c) => c.value === data.category && c.active), 422, 'Pick a category.')
    }
    if (space) return { ...data, basePrice: data.hourlyPrice ?? data.dailyPrice }
    if (data.university) need(await University.exists({ _id: data.university, active: true }), 422, 'Pick a university from the list.')
    return data
  }
  /** Files are reserved first; if saving then fails they are let go again. */
  const withFiles = async (media, opts, save) => {
    const fresh = await claim(media, opts)
    try { return await save() } catch (e) { await release(fresh); throw e }
  }

  r.post('/', signedIn, writeLimit, v.body(space ? v.space : v.product), async (req, res) => {
    const data = await prepare(req.body)
    const l = await withFiles(data, { owners: [req.me._id], folder: kind }, async () => Model.create({ ...data, owner: req.me._id, status: (await getSettings()).approval[kind] ? 'pending' : 'approved' }))
    if (!space && l.status === 'approved') notifyCampusAlerts(l).catch(() => {})
    res.status(201).json(await listing(kind, l.toObject(), req.me))
  })

  const own = async (req, verb) => {
    const l = await Model.findById(req.params.id)
    need(l, 404, "We can't find that listing.")
    need(String(l.owner) === String(req.me._id) || isAdmin(req.me), 403, `You can't ${verb} this listing.`)
    return l
  }

  r.patch('/:id', signedIn, writeLimit, space ? v.body(v.space) : v.edits(v.productEdit), async (req, res) => {
    const l = await own(req, 'edit')
    const { approval } = await getSettings()
    need(req.body.sold !== false || !l.payment, 409, 'This item was paid for on LookBuy. It goes back on sale only if you refund the buyer.')
    const before = [...l.photos, l.video].filter(Boolean)
    const { university, ...rest } = req.body
    const data = await prepare(university && university !== l.university ? req.body : rest, l)
    const media = { photos: data.photos ?? l.photos, video: 'video' in data ? data.video : l.video }
    await withFiles(media, { owners: [req.me._id, l.owner], folder: kind, kept: before }, async () => {
      l.set(data)
      // Marking something sold is not a content change. A listing an admin took down needs a check before it returns.
      if (Object.keys(data).some((k) => k !== 'sold') && !isAdmin(req.me) && (l.status !== 'approved' || approval[kind])) l.set({ status: 'pending', reason: null })
      await l.save()
    })
    await release(before.filter((u) => u !== media.video && !media.photos.includes(u)))
    if (!l.owner.equals(req.me._id)) await logAdmin(req.me, `Edited the ${what} "${l.title}"`)
    res.json(await listing(kind, l.toObject(), req.me))
  })

  r.delete('/:id', signedIn, writeLimit, async (req, res) => {
    const l = await own(req, 'delete')
    need(!l.payment || !(await Payment.exists({ _id: l.payment, status: { $in: ['held', 'problem'] } })), 409, 'Someone paid for this. Finish the sale or refund it in the wallet first.')
    // Matches only if nobody paid in the meantime.
    const gone = await Model.deleteOne({ _id: l._id, ...(!space && { payment: l.payment }) })
    need(gone.deletedCount, 409, 'Someone just paid for this. Refresh to see it.')
    if (space) {
      const open = { space: l._id, status: { $in: ['pending', 'confirmed'] }, lastDate: { $gte: nowIn().date } }
      const guests = await Booking.distinct('guest', open)
      await cancelBookings(await Booking.find(open).lean())
      await Review.deleteMany({ space: l._id })
      for (const g of guests) await notify(g, 'spaces', `"${l.title}" was taken down, so your booking was cancelled.`, '/account/bookings')
    }
    if (!l.owner.equals(req.me._id)) await notify(l.owner, space ? 'spaces' : 'campus', `An admin removed "${l.title}".`, space ? '/account/spaces' : '/account/items')
    await release([...l.photos, l.video].filter(Boolean))
    if (!l.owner.equals(req.me._id)) await logAdmin(req.me, `Deleted the ${what} "${l.title}"`)
    res.json({ ok: true })
  })

  r.post('/:id/report', signedIn, writeLimit, v.body(v.report), async (req, res) => {
    // One report per person, so a single user can't pile them up.
    const done = await Model.updateOne({ _id: req.params.id, status: 'approved', 'reports.by': { $ne: req.me._id } }, { $push: { reports: { reason: req.body.reason, by: req.me._id } } })
    if (!done.matchedCount) need(await Model.exists({ _id: req.params.id, status: 'approved' }), 404, "This listing isn't available.")
    // Several people agree something is wrong: hide it until an admin has looked. Counts again after each three.
    if (done.modifiedCount) {
      const l = await Model.findById(req.params.id, 'reports owner title').lean()
      if (l?.reports.length && l.reports.length % 3 === 0 && (await Model.updateOne({ _id: l._id, status: 'approved' }, { status: 'pending' })).modifiedCount) {
        await notify(l.owner, space ? 'spaces' : 'campus', `"${l.title}" is hidden while we check reports about it.`, space ? '/account/spaces' : '/account/items')
      }
    }
    res.json({ ok: true })
  })
  return r
}
