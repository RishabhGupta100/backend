import { Router } from 'express'
import { config } from '../config.js'
import { need } from '../lib/http.js'
import { notify } from '../lib/live.js'
import { send } from '../lib/mail.js'
import { writeLimit } from '../middleware/limits.js'
import * as v from '../middleware/validate.js'
import { CampusAlert, Product, University, User } from '../models/index.js'

const tally = async (Model, match) => new Map((await Model.aggregate([{ $match: match }, { $group: { _id: '$university', n: { $sum: 1 } } }])).map((x) => [x._id, x.n]))
const liveItems = (ids) => tally(Product, { ...(ids && { university: { $in: ids } }), status: 'approved', sold: false, hidden: false })

export async function withCounts(unis, { users = false } = {}) {
  const ids = unis.map((u) => u._id)
  const [live, people] = await Promise.all([liveItems(ids), users ? tally(User, { university: { $in: ids } }) : null])
  return unis.map((u) => ({ id: u._id, name: u.name, city: u.city, state: u.state, active: u.active, listings: live.get(u._id) ?? 0, ...(people && { users: people.get(u._id) ?? 0 }) }))
}

const plain = (s) => s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[.'’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
/**
 * Finds universities by name, short name (IIT, DU, IGNOU), city or state. Every word typed must start a word
 * somewhere. Best first: exact short name, then name, then busiest campus. About 1,400 rows, so this stays in memory.
 */
export async function findUniversities({ q = '', limit, all = false }) {
  const [rows, live] = await Promise.all([University.find(all ? {} : { active: true }).lean(), liveItems()])
  const term = plain(q)
  const words = term.split(' ').filter(Boolean)
  const scored = []
  for (const u of rows) {
    const name = plain(u.name)
    const alias = plain(u.alias ?? '')
    const hay = ` ${name} ${alias} ${plain(u.city)} ${plain(u.state ?? '')}`
    if (!words.every((w) => hay.includes(` ${w}`))) continue
    const score = !term ? 0 : ` ${alias} `.includes(` ${term} `) || name === term ? 3 : name.startsWith(term) ? 2 : words.every((w) => ` ${name}`.includes(` ${w}`)) ? 1 : 0
    scored.push({ u, score, n: live.get(u._id) ?? 0 })
  }
  scored.sort((a, b) => b.score - a.score || b.n - a.n || a.u.name.localeCompare(b.u.name))
  return { docs: scored.slice(0, limit).map((x) => x.u), total: scored.length }
}

/** One-shot alert sent when the first item goes live at a campus people subscribed to. */
export async function notifyCampusAlerts(product) {
  if (!product?.university) return
  const subs = await CampusAlert.find({ university: product.university }).lean()
  if (!subs.length) return
  await CampusAlert.deleteMany({ _id: { $in: subs.map((s) => s._id) } })
  const uni = await University.findById(product.university, 'name').lean()
  const label = uni?.name ?? 'your campus'
  const link = `/campus/${product.university}/${product._id}`
  const text = `New item at ${label}: "${product.title}"`
  const seller = String(product.owner)
  for (const s of subs) {
    if (s.user && String(s.user) === seller) continue
    if (s.user) notify(s.user, 'campus', text, link).catch(() => {})
    else if (config.brevoKey) {
      send(s.email, text, `${text}\n\nOpen it: ${config.clientUrls[0]}${link}`).catch((e) => console.error('Campus alert email failed:', e.message))
    }
  }
}

const r = Router()
r.get('/', v.query(v.uniSearch), async (req, res) => {
  const { docs, total } = await findUniversities(req.q)
  res.json({ items: await withCounts(docs), total })
})
r.get('/:id/nearby', async (req, res) => {
  const id = String(req.params.id)
  const u = await University.findOne({ _id: id, active: true }).lean()
  need(u, 404, "We can't find that university.")
  const live = await liveItems()
  const city = plain(u.city || '')
  const state = plain(u.state || '')
  const activeIds = [...live.entries()].filter(([uid, n]) => uid !== id && n > 0).map(([uid]) => uid)
  if (!activeIds.length) return res.json({ items: [] })
  const rows = await University.find({ _id: { $in: activeIds }, active: true }).lean()
  const ranked = rows.map((x) => {
    const scope = city && plain(x.city || '') === city ? 'city' : state && plain(x.state || '') === state ? 'state' : 'popular'
    const rank = scope === 'city' ? 2 : scope === 'state' ? 1 : 0
    return { x, scope, rank, n: live.get(x._id) ?? 0 }
  }).sort((a, b) => b.rank - a.rank || b.n - a.n || a.x.name.localeCompare(b.x.name)).slice(0, 6)
  res.json({
    items: ranked.map(({ x, scope, n }) => ({ id: x._id, name: x.name, city: x.city, state: x.state, active: x.active, listings: n, scope })),
  })
})
r.post('/:id/alerts', writeLimit, v.body(v.campusAlert), async (req, res) => {
  const id = String(req.params.id)
  const u = await University.findOne({ _id: id, active: true }).lean()
  need(u, 404, "We can't find that university.")
  const email = req.me?.email ?? req.body.email
  need(email, 422, 'Enter a valid email address.')
  await CampusAlert.updateOne(
    { university: id, email },
    { $setOnInsert: { university: id, email, user: req.me?._id ?? null } },
    { upsert: true },
  )
  res.status(201).json({ ok: true, email })
})
r.get('/:id', async (req, res) => {
  const u = await University.findOne({ _id: String(req.params.id), active: true }).lean()
  need(u, 404, "We can't find that university.")
  res.json((await withCounts([u]))[0])
})
export default r
