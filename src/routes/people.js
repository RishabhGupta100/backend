import { Router } from 'express'
import { need } from '../lib/http.js'
import { listings } from '../lib/views.js'
import * as v from '../middleware/validate.js'
import { Product, Space, University, User } from '../models/index.js'

const r = Router()
r.param('id', v.objectId)
/** What anyone can see about a seller or host. Never contact details. */
r.get('/:id', async (req, res) => {
  const u = await User.findOne({ _id: req.params.id, status: 'active', verified: true }, 'name university createdAt').lean()
  need(u, 404, "This person isn't on LookBuy any more.")
  const live = { owner: u._id, status: 'approved', hidden: false }
  const [uni, products, spaces] = await Promise.all([
    u.university && University.findById(u.university, 'name').lean(),
    Product.find({ ...live, sold: false }).sort({ createdAt: -1 }).limit(48).lean(), Space.find(live).sort({ createdAt: -1 }).limit(48).lean(),
  ])
  const count = spaces.reduce((n, s) => n + s.reviewCount, 0)
  res.json({
    id: String(u._id), name: u.name, createdAt: u.createdAt, universityName: uni?.name ?? null,
    rating: count ? spaces.reduce((n, s) => n + s.rating * s.reviewCount, 0) / count : null, reviewCount: count,
    products: await listings('products', products, req.me), spaces: await listings('spaces', spaces, req.me),
  })
})
export default r
