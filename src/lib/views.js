import { nowIn } from './time.js'
import { config } from '../config.js'
import { isAdmin } from '../middleware/auth.js'
import { Product, University, User } from '../models/index.js'

const by = (rows) => new Map(rows.map((r) => [String(r._id), r]))
const ids = (list) => [...new Set(list.filter(Boolean).map(String))]
const uniNames = async (list) => by(await University.find({ _id: { $in: ids(list) } }, 'name').lean())
const people = async (list, extra = '') => by(await User.find({ _id: { $in: ids(list) } }, `name university createdAt ${extra}`).lean())
const person = (u) => u && { id: String(u._id), name: u.name, university: u.university, createdAt: u.createdAt }

const same = (a, b) => String(a) === String(b)

export async function profile(u) {
  return (await profiles([u]))[0]
}
export async function profiles(list) {
  const unis = await uniNames(list.map((u) => u.university))
  return list.map((u) => ({
    id: String(u._id), name: u.name, email: u.email, phone: u.phone, university: u.university, role: u.role, status: u.status,
    verified: u.verified, createdAt: u.createdAt, lastLogin: u.lastLogin ?? null, emails: u.emails ?? true, universityName: unis.get(u.university)?.name ?? null,
  }))
}

const COMMON = ['title', 'category', 'description', 'photos', 'video', 'status', 'createdAt']
const SHOWN = {
  products: [...COMMON, 'university', 'condition', 'price', 'originalPrice', 'negotiable', 'pickup', 'sold'],
  spaces: [...COMMON, 'city', 'area', 'hourlyPrice', 'dailyPrice', 'capacity', 'amenities', 'rules', 'openDays', 'openHour', 'closeHour', 'rating', 'reviewCount'],
}
/** What a listing looks like to `me`. Address, rejection reason and reports are left out for everyone else. */
export async function listings(kind, docs, me) {
  const [owners, unis] = await Promise.all([people(docs.map((d) => d.owner)), uniNames(docs.map((d) => d.university))])
  const admin = isAdmin(me)
  return docs.map((d) => {
    const inside = admin || String(d.owner) === String(me?._id)
    return {
      id: String(d._id), kind, owner: String(d.owner), ...Object.fromEntries(SHOWN[kind].map((k) => [k, d[k]])),
      seller: person(owners.get(String(d.owner))), universityName: unis.get(d.university)?.name ?? null,
      ...(inside && { reason: d.reason, ...(kind === 'spaces' && { address: d.address }) }),
      ...(admin && { reports: d.reports, reportCount: d.reports.length }),
    }
  })
}
export const listing = async (kind, doc, me) => (await listings(kind, [doc], me))[0]

export const isOver = (b, now) => (b.mode === 'daily' ? b.lastDate < now.date : b.date < now.date || (b.date === now.date && b.endHour <= now.hour))

/** What someone paid for or sold, seen from `me`. */
export async function payments(docs, me) {
  const who = await people(docs.flatMap((p) => [p.user, p.seller]))
  return docs.map((p) => ({
    id: String(p._id), title: p.title, amount: p.amount, status: p.status, kind: p.kind, problem: p.problem ?? null, at: p.paidAt, releaseAt: p.releaseAt, chat: p.chat ? String(p.chat) : null,
    buying: same(p.user, me._id), buyer: person(who.get(String(p.user))), seller: person(who.get(String(p.seller))),
  }))
}

/** The other person, the listing and what `me` hasn't read yet. */
export async function chats(docs, me, { reports = false } = {}) {
  const who = by(await User.find({ _id: { $in: ids(docs.flatMap((c) => [c.owner, c.guest])) } }, 'name university createdAt status').lean())
  const items = by(await Product.find({ _id: { $in: docs.filter((c) => c.kind === 'products').map((c) => c.listing) } }, 'university').lean())
  return docs.map((c) => {
    const side = same(c.owner, me._id) ? 'owner' : 'guest'
    const other = who.get(String(side === 'owner' ? c.guest : c.owner))
    return {
      id: String(c._id), kind: c.kind, listing: String(c.listing), title: c.title, photo: c.photo, university: items.get(String(c.listing))?.university ?? null, role: side, other: person(other), gone: other?.status !== 'active',
      blocked: (me.blocked ?? []).some((x) => same(x, other?._id)), unread: c.unread[side], seen: c.unread[side === 'owner' ? 'guest' : 'owner'] === 0,
      last: c.last?.at ? { text: c.last.text, mine: same(c.last.by, me._id), at: c.last.at } : null,
      ...(reports && { owner: person(who.get(String(c.owner))), guest: person(who.get(String(c.guest))), reports: c.reports.map((r) => ({ reason: r.reason, by: String(r.by), at: r.at })) }),
    }
  })
}

/** `spaces` must be populated on each booking as `space`. Contact and address appear once confirmed. */
export async function bookings(docs, me) {
  const guests = await people(docs.flatMap((b) => [b.guest, b.host]), 'phone')
  const now = nowIn()
  return docs.map((b) => {
    const s = b.space
    const ok = b.status === 'confirmed'
    const guest = guests.get(String(b.guest))
    const mine = [b.host, b.guest].some((x) => String(x) === String(me._id))
    return {
      id: String(b._id), mode: b.mode, date: b.date, days: b.days, startHour: b.startHour, endHour: b.endHour, guests: b.guests, note: b.note,
      total: b.total, status: b.status, createdAt: b.createdAt, paid: !!b.paid, canPay: config.hasPay && ok && !b.paid && same(b.guest, me._id) && !isOver(b, now), guest: String(b.guest), host: person(guests.get(String(b.host))), reviewed: !!b.reviewed, over: isOver(b, now),
      canReview: ok && !b.reviewed && !!s && same(b.guest, me._id) && isOver(b, now),
      space: s ? { id: String(s._id), title: s.title, photos: s.photos, city: s.city, area: s.area, ...(ok && mine && { address: s.address }) } : { title: b.spaceTitle, photos: [] },
      guestInfo: { ...person(guest), ...(ok && mine && { phone: guest?.phone }) },
    }
  })
}
