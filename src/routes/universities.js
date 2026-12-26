import { Router } from 'express'
import { need } from '../lib/http.js'
import * as v from '../middleware/validate.js'
import { Product, University, User } from '../models/index.js'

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

const r = Router()
r.get('/', v.query(v.uniSearch), async (req, res) => {
  const { docs, total } = await findUniversities(req.q)
  res.json({ items: await withCounts(docs), total })
})
r.get('/:id', async (req, res) => {
  const u = await University.findOne({ _id: String(req.params.id), active: true }).lean()
  need(u, 404, "We can't find that university.")
  res.json((await withCounts([u]))[0])
})
export default r
