// npm run seed            adds the national list of universities (safe to run again)
// npm run seed -- --demo  also adds the fictional demo listings, for local work only
import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { demoData } from './demo-data.js'
import { Booking, Product, Space, University, User } from '../src/models/index.js'
import { loadUniversities } from '../src/lib/universities.js'
import { addDays } from '../src/lib/time.js'
import { localDb } from './local-db.js'

const demo = process.argv.includes('--demo')
if (demo && process.env.NODE_ENV === 'production') throw new Error('Demo data is for local work only.')
await mongoose.connect(process.env.MONGODB_URI || (await localDb()))
await loadUniversities()
console.log(`${await University.countDocuments()} universities.`)

if (demo) {
  if (await User.exists({ email: /@lookbuy\.test$/ })) console.log('Demo data is already there.')
  else {
    const data = demoData()
    // Nobody can log in as these people: the password is random and not kept.
    const passwordHash = await bcrypt.hash(randomBytes(24).toString('hex'), 10)
    const ref = new Map()
    const oid = (id) => { if (!ref.has(id)) ref.set(id, new mongoose.Types.ObjectId()); return ref.get(id) }
    const off = new Set(data.users.filter((u) => u.status !== 'active').map((u) => u.id))
    const row = ({ id, owner, reports, ...x }) => ({ _id: oid(id), ...x, owner: oid(owner), hidden: off.has(owner), reports: reports.map((r) => ({ reason: r.reason, at: r.at })) })
    await User.insertMany(data.users.map(({ id, role, ...u }) => ({ _id: oid(id), ...u, role: 'user', passwordHash })))
    await Product.insertMany(data.products.map(row))
    await Space.insertMany(data.spaces.map((s) => ({ ...row(s), basePrice: s.hourlyPrice ?? s.dailyPrice })))
    await Booking.insertMany(data.bookings.map(({ id, space, guest, ...b }) => {
      const s = data.spaces.find((x) => x.id === space)
      return { _id: oid(id), ...b, space: oid(space), guest: oid(guest), host: oid(s.owner), spaceTitle: s.title, lastDate: addDays(b.date, Math.max(0, b.days - 1)) }
    }))
    console.log(`Demo data added: ${data.users.length} people, ${data.products.length} items, ${data.spaces.length} spaces.`)
  }
}
await mongoose.disconnect()
process.exit(0)
