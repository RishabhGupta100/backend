import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { request } from 'node:http'
import path from 'node:path'
import { after, before, test } from 'node:test'
import '../scripts/mongo-binary.js'
import { MongoMemoryReplSet } from 'mongodb-memory-server-core'

Object.assign(process.env, { NODE_ENV: 'test', JWT_SECRET: 'x'.repeat(40), OTP_DEV_ECHO: 'true', TRUST_PROXY: '1', SUPER_ADMIN_EMAIL: 'powner@example.com', PORT: '4099', API_URL: 'http://localhost:4099', CLIENT_URL: 'http://localhost:5173' })
for (const k of ['BREVO_API_KEY', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_URL', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'WALLET_TOPUPS']) delete process.env[k]

const { default: mongoose } = await import('mongoose')
const { createApp } = await import('../src/app.js')
const { Booking, Otp, Product, Space, University, Upload, User } = await import('../src/models/index.js')
const { cleanUp } = await import('../src/lib/storage.js')
const { addDays, nowIn } = await import('../src/lib/time.js')

const API = 'http://localhost:4099/api'
let db, server
const made = new Set()
let ip = 0
/** Each call comes from its own address unless `from` says otherwise, so rate limits only show up where tested. */
async function call(method, url, { as, body, from } = {}) {
  const res = await fetch(API + url, {
    method, headers: { ...(body && { 'Content-Type': 'application/json' }), ...(as && { Authorization: `Bearer ${as.token ?? as}` }), 'X-Forwarded-For': from ?? `10.0.${(++ip >> 8) & 255}.${ip & 255}` },
    body: body && JSON.stringify(body),
  })
  return { status: res.status, data: await res.json(), headers: res.headers }
}
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.data)); return r.data }
const fails = (r, status, text) => { assert.equal(r.status, status, JSON.stringify(r.data)); if (text) assert.match(r.data.message, text) }

const person = (n, extra) => ({ name: `Person ${n}`, email: `p${n}@example.com`, phone: '98765 43210', university: 'uni-a', password: 'correct horse', ...extra })
async function join(n, extra) {
  const { devCode, email } = ok(await call('POST', '/auth/register', { body: person(n, extra) }))
  const s = ok(await call('POST', '/auth/verify-otp', { body: { email, code: devCode } }))
  return { token: s.token, id: s.user.id, email }
}
async function upload(who, folder = 'products', contentType = 'image/webp', bytes = 64) {
  const { uploadUrl, publicUrl } = ok(await call('POST', '/uploads/presign', { as: who, body: { folder, contentType, size: bytes } }))
  made.add(who.id)
  const put = await fetch(new URL(uploadUrl, API), { method: 'PUT', body: Buffer.alloc(bytes, 1), headers: { 'Content-Type': contentType } })
  assert.equal(put.status, 200)
  return publicUrl
}
const item = (photos, extra) => ({ title: 'Table fan, 3 speeds', category: 'hostel', condition: 'good', price: 600, originalPrice: null, negotiable: true, description: 'Works well and is one year old.', pickup: 'Main gate', photos, video: null, university: 'uni-a', ...extra })
const place = (photos, extra) => ({ title: 'Sunny roof terrace', category: 'rooftop', description: 'Open terrace with a good view of the city.', city: 'Pune', area: 'Baner', address: '12 Secret Lane', hourlyPrice: 500, dailyPrice: 3000, capacity: 10, amenities: ['Wi-Fi'], rules: ['No drones'], openDays: [0, 1, 2, 3, 4, 5, 6], openHour: 8, closeHour: 20, photos, video: null, ...extra })

let boss, admin
before(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 60000 }] })
  await mongoose.connect(db.getUri('test'))
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()))
  await University.create([{ _id: 'uni-a', name: 'Uni A', city: 'Pune' }, { _id: 'uni-b', name: 'Uni B', city: 'Goa' }])
  server = createApp().listen(4099)
  ;[boss, admin] = await Promise.all([join('boss'), join('admin')])
  await User.updateOne({ _id: boss.id }, { role: 'superadmin' })
  await User.updateOne({ _id: admin.id }, { role: 'admin' })
  // Most tests here follow a listing through approval. The default, live at once, has its own test.
  ok(await call('PATCH', '/admin/settings', { as: boss, body: { approval: { products: true, spaces: true } } }))
})
after(async () => {
  server?.close()
  server?.closeAllConnections()
  await mongoose.disconnect()
  await db?.stop()
  for (const f of ['products', 'spaces']) for (const id of made) await rm(path.resolve(import.meta.dirname, '../.uploads', f, id), { recursive: true, force: true })
})

test('register: validates, needs the emailed code, then logs in', async () => {
  fails(await call('POST', '/auth/register', { body: person(1, { phone: '123' }) }), 422, /10-digit/)
  fails(await call('POST', '/auth/register', { body: person(1, { university: 'nope' }) }), 422, /university/)
  const sent = ok(await call('POST', '/auth/register', { body: person(1) }))
  const wrong = sent.devCode === '111111' ? '222222' : '111111'
  fails(await call('POST', '/auth/verify-otp', { body: { email: sent.email, code: wrong } }), 400, /doesn't match/)
  const unverified = await call('POST', '/auth/login', { body: { email: 'p1@example.com', password: 'correct horse' } })
  fails(unverified, 429, /Wait/)
  const s = ok(await call('POST', '/auth/verify-otp', { body: { email: 'P1@Example.com', code: sent.devCode } }))
  assert.equal(s.user.universityName, 'Uni A')
  assert.equal(s.user.role, 'user')
  assert.ok(!JSON.stringify(s).includes('assword'))
  fails(await call('POST', '/auth/verify-otp', { body: { email: sent.email, code: sent.devCode } }), 400, /expired/)
  fails(await call('POST', '/auth/register', { body: person(1) }), 409)
  ok(await call('POST', '/auth/login', { body: { email: 'p1@example.com', password: 'correct horse' } }))
  fails(await call('POST', '/auth/login', { body: { email: 'p1@example.com', password: 'wrong' } }), 401)
  fails(await call('POST', '/auth/login', { body: { email: { $gt: '' }, password: { $gt: '' } } }), 422)
})

test('role and status cannot be set by the user', async () => {
  const u = await join('sneaky', { role: 'superadmin', status: 'active' })
  ok(await call('PATCH', '/auth/me', { as: u, body: { name: 'New Name', role: 'admin' } }))
  const me = ok(await call('GET', '/auth/me', { as: u }))
  assert.deepEqual([me.name, me.role, me.university], ['New Name', 'user', 'uni-a'])
  fails(await call('GET', '/admin/stats', { as: u }), 403)
  fails(await call('GET', '/admin/stats'), 401)
})

test('OTP: five wrong tries lock the code, even in parallel', async () => {
  const { email, devCode } = ok(await call('POST', '/auth/register', { body: person('otp') }))
  const wrong = devCode === '000000' ? '000001' : '000000'
  const tries = await Promise.all([...Array(12)].map(() => call('POST', '/auth/verify-otp', { body: { email, code: wrong } })))
  assert.equal(tries.filter((r) => r.status === 400).length, 5)
  fails(await call('POST', '/auth/verify-otp', { body: { email, code: devCode } }), 429)
})

test('OTP: expires, waits between sends, and has a daily cap', async () => {
  const { email, devCode } = ok(await call('POST', '/auth/register', { body: person('exp') }))
  fails(await call('POST', '/auth/resend-otp', { body: { email, purpose: 'verify' } }), 429, /Wait/)
  await Otp.updateOne({ email }, { expiresAt: new Date(Date.now() - 1000) })
  fails(await call('POST', '/auth/verify-otp', { body: { email, code: devCode } }), 400, /expired/)
  await Otp.updateOne({ email }, { sentAt: new Date(0), sends: 10 })
  fails(await call('POST', '/auth/resend-otp', { body: { email, purpose: 'verify' } }), 429, /today/)
})

test('forgot password does not reveal accounts, and a reset signs out old sessions', async () => {
  const u = await join('forgot')
  const real = ok(await call('POST', '/auth/forgot', { body: { email: u.email } }))
  const fake = ok(await call('POST', '/auth/forgot', { body: { email: 'nobody@example.com' } }))
  delete real.devCode // only present in local echo mode
  assert.deepEqual(Object.keys(real), Object.keys(fake))
  const rows = [u.email, 'nobody@example.com'].map((email) => call('POST', '/auth/forgot', { body: { email } }))
  assert.deepEqual((await Promise.all(rows)).map((r) => r.status), [429, 429])
  await Otp.updateOne({ email: u.email, purpose: 'reset' }, { sentAt: new Date(0) })
  const { devCode } = ok(await call('POST', '/auth/resend-otp', { body: { email: u.email, purpose: 'reset' } }))
  fails(await call('POST', '/auth/verify-otp', { body: { email: u.email, code: devCode } }), 400) // a reset code is not a login code
  ok(await call('POST', '/auth/reset', { body: { email: u.email, code: devCode, password: 'new password 1' } }))
  fails(await call('GET', '/auth/me', { as: u }), 401)
  ok(await call('POST', '/auth/login', { body: { email: u.email, password: 'new password 1' } }))
})

test('login attempts are limited', async () => {
  const from = '99.1.1.1'
  const r = []
  for (let i = 0; i < 12; i++) r.push((await call('POST', '/auth/login', { from, body: { email: 'target@example.com', password: 'x' } })).status)
  assert.deepEqual(r.slice(-2), [429, 429])
})

test('an item is hidden until approved, and again after an edit', async () => {
  const [seller, other] = await Promise.all([join('s1'), join('s2')])
  const photo = await upload(seller)
  const p = ok(await call('POST', '/products', { as: seller, body: item([photo], { title: 'Unique lamp zzz', status: 'approved' }) }), 201)
  assert.equal(p.status, 'pending')
  const search = async () => ok(await call('GET', '/products?university=uni-a&q=lamp%20ZZZ')).total
  assert.equal(await search(), 0)
  fails(await call('GET', `/products/${p.id}`, { as: other }), 404)
  ok(await call('GET', `/products/${p.id}`, { as: seller }))
  fails(await call('GET', `/products/${p.id}/contact`, { as: other }), 404)
  fails(await call('PATCH', `/admin/products/${p.id}`, { as: admin, body: { status: 'rejected' } }), 422)
  ok(await call('PATCH', `/admin/products/${p.id}`, { as: admin, body: { status: 'approved' } }))
  assert.equal(await search(), 1)
  assert.equal(ok(await call('GET', '/products?university=uni-b&q=lamp')).total, 0)
  fails(await call('GET', `/products/${p.id}/contact`), 401)
  assert.equal(ok(await call('GET', `/products/${p.id}/contact`, { as: other })).email, 'ps1@example.com')

  fails(await call('PATCH', `/products/${p.id}`, { as: other, body: { price: 1 } }), 403)
  fails(await call('DELETE', `/products/${p.id}`, { as: other }), 403)
  const sold = ok(await call('PATCH', `/products/${p.id}`, { as: seller, body: { sold: true } }))
  assert.deepEqual([sold.status, sold.photos, sold.price], ['approved', [photo], 600])
  assert.equal(await search(), 0)
  const edited = ok(await call('PATCH', `/products/${p.id}`, { as: seller, body: { sold: false, price: 500 } }))
  assert.equal(edited.status, 'pending')
  ok(await call('DELETE', `/products/${p.id}`, { as: seller }))
  assert.equal((await fetch(new URL(photo, API))).status, 404)
  assert.equal(await Upload.countDocuments({ url: photo }), 0)
})

test("listings can only use the owner's own finished uploads, once", async () => {
  const [a, b] = await Promise.all([join('u1'), join('u2')])
  const photo = await upload(a)
  fails(await call('POST', '/products', { as: b, body: item([photo]) }), 422, /uploaded properly/)
  fails(await call('POST', '/products', { as: a, body: item(['https://evil.example/x.jpg']) }), 422)
  const { publicUrl } = ok(await call('POST', '/uploads/presign', { as: a, body: { folder: 'products', contentType: 'image/webp', size: 10 } }))
  fails(await call('POST', '/products', { as: a, body: item([publicUrl]) }), 422, /finish/)
  fails(await call('POST', '/spaces', { as: a, body: place([photo]) }), 422)
  const p = ok(await call('POST', '/products', { as: a, body: item([photo]) }), 201)
  fails(await call('POST', '/products', { as: a, body: item([photo]) }), 422)
  const next = await upload(a)
  ok(await call('PATCH', `/products/${p.id}`, { as: a, body: { photos: [next] } }))
  assert.equal((await fetch(new URL(photo, API))).status, 404)
  assert.equal((await fetch(new URL(next, API))).status, 200)
  fails(await call('POST', '/uploads/presign', { as: a, body: { folder: 'products', contentType: 'text/html', size: 10 } }), 422)
  fails(await call('POST', '/uploads/presign', { as: a, body: { folder: 'products', contentType: 'image/png', size: 9e6 } }), 422, /2 MB/)
  fails(await call('POST', '/uploads/presign', { body: { folder: 'products', contentType: 'image/png', size: 10 } }), 401)

  await Upload.collection.updateMany({ url: publicUrl }, { $set: { createdAt: new Date(0) } })
  await cleanUp()
  assert.equal(await Upload.countDocuments({ url: publicUrl }), 0)
  assert.equal((await fetch(new URL(next, API))).status, 200)
})

const spaceBy = async (host, extra) => {
  const s = ok(await call('POST', '/spaces', { as: host, body: place([await upload(host, 'spaces')], extra) }), 201)
  ok(await call('PATCH', `/admin/spaces/${s.id}`, { as: admin, body: { status: 'approved' } }))
  return s
}

test('bookings: rules, privacy and no double booking', async () => {
  const [host, g1, g2] = await Promise.all([join('h1'), join('g1'), join('g2')])
  const s = await spaceBy(host)
  assert.equal(ok(await call('GET', `/spaces/${s.id}`, { as: g1 })).address, undefined)
  assert.equal(ok(await call('GET', `/spaces/${s.id}`, { as: host })).address, '12 Secret Lane')
  const day = addDays(nowIn().date, 3)
  const ask = (as, extra) => call('POST', '/bookings', { as, body: { space: s.id, mode: 'hourly', date: day, startHour: 10, endHour: 12, guests: 2, note: 'hi', total: 1, ...extra } })
  fails(await ask(host), 400, /own space/)
  fails(await ask(g1, { guests: 11 }), 422, /up to 10/)
  fails(await ask(g1, { startHour: 6 }), 422, /closed/)
  fails(await ask(g1, { endHour: 10 }), 422)
  fails(await ask(g1, { date: addDays(nowIn().date, -1) }), 422)
  fails(await ask(g1, { date: '2027-02-31' }), 422)
  const a = ok(await ask(g1), 201)
  assert.deepEqual([a.total, a.status, a.space.address], [1000, 'pending', undefined])
  const b = ok(await ask(g2, { startHour: 11, endHour: 13 }), 201)
  const c = ok(await ask(g2, { mode: 'daily', days: 2, date: addDays(day, -1), startHour: undefined, endHour: undefined }), 201)
  const d = ok(await ask(g2, { startHour: 12, endHour: 14 }), 201)
  const set = (id, as, status) => call('PATCH', `/bookings/${id}`, { as, body: { status } })
  fails(await set(a.id, g1, 'confirmed'), 403)
  fails(await set(a.id, g2, 'cancelled'), 403)

  // a, b and c all overlap. Confirm them at the same moment: exactly one may win.
  const race = await Promise.all([a, b, c].map((x) => set(x.id, host, 'confirmed')))
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409, 409], JSON.stringify(race.map((r) => r.data.message)))
  assert.equal(await Booking.countDocuments({ space: s.id, status: 'confirmed' }), 1)

  const won = race.find((r) => r.status === 200).data
  const seen = ok(await call('GET', '/bookings/mine', { as: won.guest === g1.id ? g1 : g2 })).find((x) => x.id === won.id)
  assert.equal(seen.space.address, '12 Secret Lane')
  assert.equal(ok(await call('GET', '/bookings/requests', { as: host })).find((x) => x.id === won.id).guestInfo.phone, '+91 98765 43210')
  assert.equal(ok(await call('GET', '/bookings/requests', { as: host })).find((x) => x.id === d.id).guestInfo.phone, undefined)
  assert.equal(ok(await call('GET', `/spaces/${s.id}/availability`)).length, 1)
  ok(await set(won.id, host, 'cancelled'))
  fails(await set(won.id, host, 'confirmed'), 409)
  ok(await set(d.id, host, 'confirmed'))
  ok(await call('DELETE', `/spaces/${s.id}`, { as: host }))
  const gone = ok(await call('GET', '/bookings/mine', { as: g2 })).find((x) => x.id === d.id)
  assert.deepEqual([gone.status, gone.space.title], ['cancelled', 'Sunny roof terrace'])
})

test('space filters, sorting, paging and cities', async () => {
  const host = await join('h2')
  await Promise.all([['Alpha hall', 900, null, 50], ['Beta hall', 300, 2000, 5], ['Gamma hall', null, 700, 20]].map(([title, hourlyPrice, dailyPrice, capacity]) => spaceBy(host, { title, hourlyPrice, dailyPrice, capacity, city: 'Kochi' })))
  const get = async (q) => ok(await call('GET', `/spaces?city=Kochi&${q}`))
  const names = async (q) => (await get(q)).items.map((x) => x.title[0]).join('')
  assert.equal(await names('sort=low'), 'BGA')
  assert.equal(await names('sort=high'), 'AGB')
  assert.equal(await names('mode=daily&sort=low'), 'GB')
  assert.equal(await names('mode=hourly&max=500'), 'B')
  assert.equal(await names('capacity=20&sort=low'), 'GA')
  const page = await get('limit=2')
  assert.deepEqual([page.items.length, page.total], [2, 3])
  assert.equal((await get('q=.*')).total, 0) // search text is not a pattern
  assert.ok(ok(await call('GET', '/spaces/cities')).includes('Kochi'))
  assert.equal(ok(await call('GET', '/spaces?ids=p101,bad')).total, 0)
  fails(await call('GET', '/spaces?city[$ne]=x&city=a&city=b'), 422)
})

test('blocking a user ends their session and hides their listings', async () => {
  const u = await join('bad')
  const p = ok(await call('POST', '/products', { as: u, body: item([await upload(u)], { title: 'Blocked thing qqq' }) }), 201)
  ok(await call('PATCH', `/admin/products/${p.id}`, { as: admin, body: { status: 'approved' } }))
  const total = async () => ok(await call('GET', '/products?q=qqq')).total
  assert.equal(await total(), 1)
  ok(await call('PATCH', `/admin/users/${u.id}`, { as: admin, body: { status: 'blocked' } }))
  assert.equal(await total(), 0)
  fails(await call('GET', '/auth/me', { as: u }), 401)
  fails(await call('POST', '/auth/login', { body: { email: u.email, password: 'correct horse' } }), 403, /blocked/)
  ok(await call('PATCH', `/admin/users/${u.id}`, { as: admin, body: { status: 'active' } }))
  assert.equal(await total(), 1)
  fails(await call('GET', '/auth/me', { as: u }), 401) // the old token stays dead
})

test('only a super admin manages admins', async () => {
  const u = await join('plain')
  fails(await call('PATCH', `/admin/users/${u.id}`, { as: admin, body: { role: 'admin' } }), 403)
  fails(await call('PATCH', `/admin/users/${boss.id}`, { as: admin, body: { status: 'blocked' } }), 403)
  fails(await call('PATCH', `/admin/users/${boss.id}`, { as: boss, body: { role: 'user' } }), 400)
  ok(await call('PATCH', `/admin/users/${u.id}`, { as: boss, body: { role: 'admin' } }))
  ok(await call('GET', '/admin/stats', { as: u }))
  ok(await call('PATCH', `/admin/users/${u.id}`, { as: boss, body: { role: 'user' } }))
  fails(await call('GET', '/admin/stats', { as: u }), 403)
})

test('universities: add, hide, protect from removal', async () => {
  const n = ok(await call('POST', '/admin/universities', { as: admin, body: { name: 'New Uni', city: 'Agra' } }), 201)
  assert.equal(n.id, 'new-uni')
  fails(await call('POST', '/admin/universities', { as: admin, body: { name: 'new uni', city: 'Agra' } }), 409)
  ok(await call('PATCH', `/admin/universities/${n.id}`, { as: admin, body: { active: false } }))
  const row = ok(await call('GET', '/admin/universities', { as: admin })).items.find((x) => x.id === n.id)
  assert.deepEqual([row.name, row.city, row.active], ['New Uni', 'Agra', false])
  assert.ok(!ok(await call('GET', '/universities')).items.some((x) => x.id === n.id))
  fails(await call('DELETE', '/admin/universities/uni-a', { as: admin }), 409)
  ok(await call('DELETE', `/admin/universities/${n.id}`, { as: admin }))
})

test('reports count once per person; stats and lists load', async () => {
  const [u, r1] = await Promise.all([join('rep'), join('rep1')])
  const p = ok(await call('POST', '/products', { as: u, body: item([await upload(u)]) }), 201)
  ok(await call('PATCH', `/admin/products/${p.id}`, { as: admin, body: { status: 'approved' } }))
  for (let i = 0; i < 3; i++) ok(await call('POST', `/products/${p.id}/report`, { as: r1, body: { reason: 'Fake or misleading' } }))
  assert.equal(ok(await call('GET', '/admin/products?status=reported', { as: admin })).items[0].reports.length, 1)
  assert.equal(ok(await call('GET', `/products/${p.id}`)).reports, undefined)
  const s = ok(await call('GET', '/admin/stats', { as: admin }))
  assert.equal(s.signups.length, 14)
  assert.ok(s.signups.at(-1).count > 5 && s.products.total === (await Product.countDocuments()) && s.spaces.total === (await Space.countDocuments()))
  for (const url of ['/admin/users?q=person', `/admin/users/${u.id}`, '/admin/bookings', '/admin/spaces', '/me/listings']) ok(await call('GET', url, { as: admin }))
})

test('unknown routes, bad ids, bad JSON and foreign origins', async () => {
  fails(await call('GET', '/nope'), 404)
  fails(await call('GET', '/products/abc'), 404)
  const bad = await fetch(`${API}/auth/login`, { method: 'POST', body: '{', headers: { 'Content-Type': 'application/json' } })
  assert.equal(bad.status, 400)
  const cors = async (origin) => (await fetch(`${API}/universities`, { headers: { Origin: origin } })).headers.get('access-control-allow-origin')
  assert.equal(await cors('http://localhost:5173'), 'http://localhost:5173')
  assert.equal(await cors('https://evil.example'), null)
  const forged = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: boss.id, v: 0, iss: 'lookbuy' })).toString('base64url')}.`
  fails(await call('GET', '/auth/me', { as: forged }), 401)
})

test('settings: only super admins, and they take effect', async () => {
  const set = (body, as = boss) => call('PATCH', '/admin/settings', { as, body })
  const site = async () => ok(await call('GET', '/settings'))
  fails(await set({ signupsOpen: false }, admin), 403)
  fails(await call('GET', '/admin/team', { as: admin }), 403)
  ok(await set({ announcement: { text: 'Draft text', on: false } }))
  assert.equal((await site()).announcement, null)
  ok(await set({ announcement: { text: 'Back soon', on: true } }))
  assert.equal((await site()).announcement.text, 'Back soon')
  fails(await set({ announcement: { text: '', on: true } }), 422)

  const cats = (await site()).productCategories
  const added = ok(await set({ productCategories: [...cats, { label: 'Lab coats', active: true }] })).productCategories
  assert.equal(added.at(-1).value, 'lab-coats')
  const u = await join('cat')
  const p = ok(await call('POST', '/products', { as: u, body: item([await upload(u)], { category: 'lab-coats' }) }), 201)
  fails(await set({ productCategories: cats }), 409, /Lab coats/)
  ok(await set({ productCategories: added.map((c) => (c.value === 'lab-coats' ? { ...c, active: false } : c)) }))
  fails(await call('POST', '/products', { as: u, body: item([await upload(u)], { category: 'lab-coats' }) }), 422, /category/)
  ok(await call('PATCH', `/products/${p.id}`, { as: u, body: { category: 'lab-coats', price: 5 } }))
  fails(await call('POST', '/products', { as: u, body: item([await upload(u)], { category: 'made-up' }) }), 422)
  fails(await set({ productCategories: added.map((c) => ({ ...c, active: false })) }), 422, /at least one/)
  assert.equal((await site()).announcement.text, 'Back soon') // saving one part leaves the rest alone

  ok(await set({ signupsOpen: false }))
  fails(await call('POST', '/auth/register', { body: person('late') }), 403, /paused/)
  ok(await set({ signupsOpen: true }))
})

test('team, activity log, service status and the owner account', async () => {
  const u = await join('mate')
  fails(await call('POST', '/admin/team', { as: boss, body: { email: 'none@example.com', role: 'admin' } }), 404)
  fails(await call('POST', '/admin/team', { as: admin, body: { email: u.email, role: 'admin' } }), 403)
  ok(await call('POST', '/admin/team', { as: boss, body: { email: u.email, role: 'admin' } }))
  assert.ok(ok(await call('GET', '/admin/team', { as: boss })).some((x) => x.email === u.email))
  const logs = ok(await call('GET', '/admin/logs', { as: u })).items
  assert.match(logs[0].text, /Made Person mate .* an admin/)
  assert.equal(logs[0].by, 'Person boss')
  const sys = ok(await call('GET', '/admin/system', { as: boss }))
  assert.deepEqual([sys.database.ok, sys.database.local, sys.email.ok, sys.storage.ok], [true, true, false, false])
  fails(await call('POST', '/admin/system/test-email', { as: boss }), 409)
  fails(await call('POST', '/admin/system/test-storage', { as: boss }), 409)
  const owner = await join('owner')
  assert.equal(ok(await call('GET', '/auth/me', { as: owner })).role, 'superadmin')
  fails(await call('PATCH', `/admin/users/${owner.id}`, { as: boss, body: { role: 'user' } }), 400)
})

test('codes are never shown to visitors who come through a public link', async () => {
  await join('tunnel')
  const visit = (url, body, headers) => new Promise((resolve, reject) => {
    const q = request('http://127.0.0.1:4099/api' + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, async (res) => {
      let text = ''
      for await (const part of res) text += part
      resolve({ status: res.statusCode, text })
    }).on('error', reject)
    q.end(JSON.stringify(body))
  })
  for (const headers of [{ Host: 'abc.ngrok-free.app' }, { Host: 'abc.ngrok-free.app', 'X-Forwarded-Host': 'localhost' }, { Host: 'localhost', 'X-Forwarded-Host': 'abc.ngrok-free.app' }]) {
    for (const [url, body] of [['/auth/register', person('tunnel-new')], ['/auth/forgot', { email: 'ptunnel@example.com' }], ['/auth/forgot', { email: 'nobody@example.com' }], ['/auth/resend-otp', { email: 'ptunnel@example.com', purpose: 'reset' }]]) {
      const res = await visit(url, body, headers)
      assert.equal(res.status, 503, res.text)
      assert.doesNotMatch(res.text, /devCode|\d{6}/)
    }
  }
  assert.equal(await User.countDocuments({ email: 'ptunnel-new@example.com' }), 0)
})

test('service keys: tested first, encrypted, never sent back, and only with the password', async () => {
  const { config } = await import('../src/config.js')
  const { loadServices, removeService } = await import('../src/lib/services.js')
  const { S3Client } = await import('@aws-sdk/client-s3')
  const { ServiceKey } = await import('../src/models/index.js')
  const real = { fetch: globalThis.fetch, send: S3Client.prototype.send, secret: config.jwtSecret }
  const mails = []
  let brevoOk = true, r2Ok = true, open = true
  globalThis.fetch = async (url, o) => {
    if (String(url).startsWith('https://api.brevo.com/')) { mails.push({ key: o.headers['api-key'], ...JSON.parse(o.body) }); return new Response('{}', { status: brevoOk ? 201 : 401 }) }
    if (String(url).startsWith('https://photos.example.com/')) return new Response('ok', { status: open ? 200 : 404 })
    return real.fetch(url, o)
  }
  S3Client.prototype.send = async () => { if (!r2Ok) throw new Error('AccessDenied'); return {} }
  const password = 'correct horse'
  const mail = { password, key: 'xkeysib-test-value-WXYZ', from: 'hello@example.com', name: 'LookBuy' }
  const r2 = { password, account: 'a'.repeat(32), key: 'access-key-1234', secret: 'secret-key-5678', bucket: 'lookbuy-photos', publicUrl: 'https://photos.example.com/' }
  const post = (url, body, as = boss) => call('POST', `/admin/services/${url}`, { as, body })
  try {
    fails(await post('email', mail, admin), 403)
    fails(await post('email', { ...mail, password: 'nope' }), 403, /password/)
    fails(await post('email', { ...mail, key: '' }), 422, /API key/)
    brevoOk = false
    fails(await post('email', mail), 422, /refused/)
    assert.equal(await ServiceKey.countDocuments(), 0) // a refused key is not saved
    assert.equal(config.brevoKey, undefined)
    brevoOk = true
    const saved = await post('email', mail)
    assert.deepEqual([ok(saved).email.ok, saved.data.email.source, saved.data.email.keyEnd], [true, 'panel', 'WXYZ'])
    assert.ok(!JSON.stringify([saved.data, ok(await call('GET', '/admin/system', { as: boss })), await ServiceKey.find().lean()]).includes('xkeysib'))
    ok(await post('email', { ...mail, key: '', from: 'new@example.com' })) // an empty key keeps the saved one
    const sent = ok(await call('POST', '/auth/register', { body: person('brevo') }))
    assert.equal(mails.at(-1).to[0].email, sent.email)
    assert.deepEqual([mails.at(-1).key, mails.at(-1).sender.email], [mail.key, 'new@example.com'])

    const before = await upload(boss) // a local file from before R2
    for (const bad of [{ account: 'evil.example.com/#' }, { publicUrl: 'http://photos.example.com' }, { publicUrl: 'https://localhost' }, { publicUrl: 'https://127.0.0.1' }, { bucket: 'Bad Name' }]) fails(await post('storage', { ...r2, ...bad }), 422)
    r2Ok = false
    fails(await post('storage', r2), 422, /refused/)
    r2Ok = true; open = false
    fails(await post('storage', r2), 422, /public address/)
    open = true
    const st = ok(await post('storage', r2)).storage
    assert.deepEqual([st.ok, st.publicUrl, st.keyEnd, st.secretEnd], [true, 'https://photos.example.com', '1234', '5678'])
    const signed = ok(await call('POST', '/uploads/presign', { as: boss, body: { folder: 'products', contentType: 'image/webp', size: 64 } }))
    assert.match(signed.uploadUrl, /^https:\/\/.*r2\.cloudflarestorage\.com\//)
    assert.match(signed.publicUrl, /^https:\/\/photos\.example\.com\/products\//)
    assert.equal((await real.fetch(new URL(before, API))).status, 200)
    ok(await call('POST', '/products', { as: boss, body: item([before]) }), 201)

    config.brevoKey = undefined
    await loadServices() // what a restart does
    assert.equal(config.brevoKey, mail.key)
    config.jwtSecret = 'y'.repeat(40)
    await loadServices()
    assert.equal(config.brevoKey, undefined)
    config.jwtSecret = real.secret
    assert.equal(ok(await call('GET', '/admin/system', { as: boss })).email.source, 'unreadable')
    fails(await post('email/remove', { password: 'nope' }), 403)
    ok(await post('email/remove', { password }))
    assert.equal(ok(await post('storage/remove', { password })).storage.ok, false)
    assert.equal(await ServiceKey.countDocuments(), 0)
    const logs = ok(await call('GET', '/admin/logs', { as: boss })).items.map((l) => l.text).join()
    assert.match(logs, /Changed the email service/)
    assert.ok(!logs.includes('xkeysib'))
  } finally {
    Object.assign(globalThis, { fetch: real.fetch })
    S3Client.prototype.send = real.send
    config.jwtSecret = real.secret
    await Promise.all(['email', 'storage'].map((x) => removeService(x)))
  }
})

test('without approval listings go live at once; three reports hide them; a taken-down one needs a check', async () => {
  const set = (on) => call('PATCH', '/admin/settings', { as: boss, body: { approval: { products: on, spaces: on } } })
  ok(await set(false))
  try {
    const [u, a, b, c] = await Promise.all(['fast', 'flag1', 'flag2', 'flag3'].map((n) => join(n)))
    const p = ok(await call('POST', '/products', { as: u, body: item([await upload(u)]) }), 201)
    assert.equal(p.status, 'approved')
    ok(await call('GET', `/products/${p.id}`))
    assert.equal(ok(await call('PATCH', `/products/${p.id}`, { as: u, body: { price: 650 } })).status, 'approved')
    for (const x of [a, a, b]) ok(await call('POST', `/products/${p.id}/report`, { as: x, body: { reason: 'Fake or misleading' } }))
    ok(await call('GET', `/products/${p.id}`)) // one person can't do it alone
    ok(await call('POST', `/products/${p.id}/report`, { as: c, body: { reason: 'Fake or misleading' } }))
    fails(await call('GET', `/products/${p.id}`), 404)
    ok(await call('PATCH', `/admin/products/${p.id}`, { as: admin, body: { status: 'rejected', reason: 'Fake' } }))
    assert.equal(ok(await call('PATCH', `/products/${p.id}`, { as: u, body: { price: 600 } })).status, 'pending')
  } finally { ok(await set(true)) }
  const u = await join('big')
  fails(await call('POST', '/uploads/presign', { as: u, body: { folder: 'products', contentType: 'image/webp', size: 2 * 1048576 + 1 } }), 422, /2 MB/)
  fails(await call('POST', '/uploads/presign', { as: u, body: { folder: 'products', contentType: 'video/mp4', size: 5 * 1048576 + 1 } }), 422, /5 MB/)
  ok(await call('POST', '/uploads/presign', { as: u, body: { folder: 'products', contentType: 'video/mp4', size: 5 * 1048576 } }))
})

test('payments: Razorpay, wallet, holding, refunds, withdrawals and nobody paid twice', async () => {
  const { config } = await import('../src/config.js')
  const { createHmac } = await import('node:crypto')
  const { checkPayments } = await import('../src/lib/pay.js')
  const { removeService } = await import('../src/lib/services.js')
  const { Entry, Payment, Wallet, Withdrawal } = await import('../src/models/index.js')
  const real = globalThis.fetch
  const orders = new Map() // stands in for Razorpay
  let good = true
  globalThis.fetch = async (url, o) => {
    if (!String(url).startsWith('https://api.razorpay.com/v1')) return real(url, o)
    const path = String(url).slice(27)
    const say = (x, status = 200) => new Response(JSON.stringify(x), { status })
    if (!good) return say({ error: { description: 'Authentication failed' } }, 401)
    if (path === '/orders' && o.method === 'POST') { const b = JSON.parse(o.body); const id = `order_${orders.size + 1}`; orders.set(id, { ...b, id, items: [] }); return say(orders.get(id)) }
    const got = path.match(/^\/orders\/(\w+)\/payments$/)
    return say(got ? { items: orders.get(got[1]).items } : { items: [] })
  }
  const secret = 'test-secret-ABCD'
  const sign = (text, key = secret) => createHmac('sha256', key).update(text).digest('hex')
  const arrive = (order, extra) => { const x = { id: `pay_${order}`, order_id: order, amount: orders.get(order).amount, currency: 'INR', status: 'captured', ...extra }; orders.get(order).items.push(x); return x }
  const keys = { password: 'correct horse', key: 'rzp_test_abcdefgh1234', secret, webhook: 'hook-secret', topups: false }
  const post = (as, url, body) => call('POST', `/payments${url}`, { as, body: body ?? {} })
  const wallet = async (as) => ok(await call('GET', '/payments/wallet', { as }))
  const money = async (as) => { const w = await wallet(as); return [w.balance, w.held] }
  const verify = async (as, p) => { arrive(p.order); return post(as, `/${p.id}/verify`, { payment: `pay_${p.order}`, signature: sign(`${p.order}|pay_${p.order}`) }) }
  const [seller, buyer, rival] = await Promise.all(['seller', 'buyer', 'rival'].map((n) => join(`pay-${n}`)))
  try {
    const first = await live(seller)
    fails(await post(buyer, '', { purpose: 'product', id: first.id, method: 'razorpay' }), 409, /switched on/)
    assert.equal(ok(await call('GET', '/settings')).payments.on, false)
    fails(await call('POST', '/admin/services/payments', { as: admin, body: keys }), 403)
    good = false
    fails(await call('POST', '/admin/services/payments', { as: boss, body: keys }), 422, /refused/)
    good = true
    const sys = ok(await call('POST', '/admin/services/payments', { as: boss, body: keys }))
    assert.deepEqual([sys.payments.ok, sys.payments.test, sys.payments.secretEnd], [true, true, 'ABCD'])
    assert.ok(!JSON.stringify(sys).includes(secret))
    fails(await call('POST', '/admin/services/payments', { as: boss, body: { ...keys, key: 'rzp_live_other12345', secret: '' } }), 422, /secret/) // a new key ID needs its own secret
    assert.equal(ok(await call('GET', '/settings')).payments.on, true)

    // Paying with Razorpay
    fails(await post(seller, '', { purpose: 'product', id: first.id, method: 'razorpay' }), 400, /own/)
    const p = ok(await post(buyer, '', { purpose: 'product', id: first.id, method: 'razorpay' }), 201)
    const late = ok(await post(rival, '', { purpose: 'product', id: first.id, method: 'razorpay' }), 201)
    assert.equal(orders.get(p.order).amount, 60000)
    fails(await post(buyer, `/${p.id}/verify`, { payment: 'pay_x', signature: sign('nonsense') }), 400)
    fails(await post(buyer, `/${p.id}/verify`, { payment: 'pay_x', signature: sign(`${p.order}|pay_x`) }), 409, /still confirming/)
    arrive(p.order, { amount: 100 }) // a payment of the wrong amount never counts
    fails(await post(buyer, `/${p.id}/verify`, { payment: 'pay_x', signature: sign(`${p.order}|pay_x`) }), 409)
    fails(await post(rival, `/${p.id}/verify`, { payment: 'pay_x', signature: sign(`${p.order}|pay_x`) }), 404)
    assert.deepEqual(await money(seller), [0, 0])
    arrive(p.order)
    const body = JSON.stringify({ event: 'order.paid', payload: { payment: { entity: orders.get(p.order).items[1] } } })
    const hook = (signature) => real(`${API}/payments/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signature }, body })
    assert.equal((await hook(sign(body, 'wrong'))).status, 400)
    assert.deepEqual(await money(seller), [0, 0])
    // The page and the webhook (sent twice) report the same payment at the same moment.
    const all = await Promise.all([hook(sign(body, 'hook-secret')), hook(sign(body, 'hook-secret')), post(buyer, `/${p.id}/verify`, { payment: 'pay_x', signature: sign(`${p.order}|pay_x`) })])
    assert.deepEqual(all.map((x) => x.status), [200, 200, 200])
    assert.deepEqual(await money(seller), [0, 600])

    // The seller hears who paid, with a conversation ready
    const news = ok(await call('GET', '/me/notifications?section=campus', { as: seller })).items.filter((n) => /paid/.test(n.text))
    assert.equal(news.length, 1)
    assert.match(news[0].text, /Person pay-buyer paid ₹600/)
    const chat = ok(await call('GET', `/chats/${news[0].link.split('/').pop()}`, { as: seller }))
    assert.deepEqual([chat.messages.length, chat.messages[0].system], [1, true])
    ok(await call('POST', `/chats/${chat.id}/messages`, { as: seller, body: { text: 'Paid ₹600 on LookBuy' } }), 201)
    assert.equal(ok(await call('GET', `/chats/${chat.id}`, { as: buyer })).messages[1].system, undefined) // people can't fake that line

    // Second payer of the same item gets the money back in the wallet
    assert.equal(ok(await verify(rival, late)).status, 'refunded')
    assert.deepEqual([await money(rival), await money(seller)], [[600, 0], [0, 600]])
    fails(await call('PATCH', `/products/${first.id}`, { as: seller, body: { sold: false } }), 409, /paid/)
    fails(await call('DELETE', `/products/${first.id}`, { as: seller }), 409)
    fails(await call('POST', '/me/delete', { as: seller, body: { password: 'correct horse' } }), 409, /wallet|payment/)

    // Held money can't be withdrawn until the buyer confirms
    const out = { amount: 600, upi: 'seller@okbank', password: 'correct horse' }
    fails(await post(seller, '/wallet/withdraw', out), 409, /enough/)
    fails(await post(seller, `/${p.id}/received`), 404)
    ok(await post(buyer, `/${p.id}/received`))
    fails(await post(buyer, `/${p.id}/received`), 409)
    fails(await post(seller, `/${p.id}/refund`), 409)
    assert.deepEqual(await money(seller), [600, 0])
    fails(await post(seller, '/wallet/withdraw', { ...out, password: 'nope' }), 403)
    fails(await post(seller, '/wallet/withdraw', { ...out, upi: undefined, account: '123' }), 422)
    fails(await post(seller, '/wallet/withdraw', { ...out, amount: -600 }), 422)
    const twice = await Promise.all([post(seller, '/wallet/withdraw', out), post(seller, '/wallet/withdraw', out)])
    assert.deepEqual(twice.map((x) => x.status).sort(), [201, 409])
    assert.ok(!JSON.stringify(await Withdrawal.find().lean()).includes('seller@okbank')) // kept encrypted
    fails(await call('GET', '/admin/payments', { as: admin }), 403)
    const [w] = ok(await call('GET', '/admin/payments', { as: boss })).withdrawals
    assert.deepEqual([w.amount, w.details.upi], [600, 'seller@okbank'])
    fails(await call('POST', `/admin/withdrawals/${w.id}`, { as: boss, body: { status: 'paid' } }), 422, /UTR/)
    ok(await call('POST', `/admin/withdrawals/${w.id}`, { as: boss, body: { status: 'rejected', reason: 'Wrong UPI ID' } }))
    fails(await call('POST', `/admin/withdrawals/${w.id}`, { as: boss, body: { status: 'paid', reference: 'UTR1234' } }), 409)
    assert.deepEqual(await money(seller), [600, 0])

    // Paying from the wallet: two people race for one item, one item each time
    const add = ok(await post(buyer, '/topup', { amount: 600 }), 201)
    fails(await post(buyer, '/topup', { amount: 10001 }), 422)
    ok(await verify(buyer, add))
    ok(await post(buyer, `/${add.id}/verify`, { payment: `pay_${add.order}`, signature: sign(`${add.order}|pay_${add.order}`) })) // reported again: no second credit
    assert.deepEqual(await money(buyer), [600, 0])
    const second = await live(seller)
    const third = await live(seller)
    const race = await Promise.all([buyer, rival].map((x) => post(x, '', { purpose: 'product', id: second.id, method: 'wallet' })))
    assert.deepEqual(race.map((x) => x.status).sort(), [201, 409])
    const [won, lost] = race[0].status === 201 ? [buyer, rival] : [rival, buyer]
    assert.deepEqual([await money(won), await money(lost)], [[0, 0], [600, 0]])
    const same = await Promise.all([1, 2].map(() => post(lost, '', { purpose: 'product', id: third.id, method: 'wallet' })))
    assert.deepEqual(same.map((x) => x.status).sort(), [201, 409])
    fails(await post(won, '', { purpose: 'product', id: (await live(seller)).id, method: 'wallet' }), 409, /enough/)

    // A reported payment waits for an admin; a refund puts the item back on sale
    const bought = same.find((x) => x.status === 201).data
    ok(await post(lost, `/${bought.id}/problem`, { reason: 'It is broken' }))
    await Payment.updateMany({ status: { $in: ['held', 'problem'] } }, { releaseAt: new Date(0) })
    await checkPayments()
    assert.deepEqual(await money(seller), [1200, 600]) // the clock freed the other one only
    ok(await call('POST', `/admin/payments/${bought.id}`, { as: boss, body: { action: 'refund' } }))
    assert.deepEqual([await money(lost), await money(seller)], [[600, 0], [1200, 0]])
    assert.equal(ok(await call('GET', `/products/${third.id}`)).sold, false)

    // A page closed too early: the regular check finds the payment
    const shut = ok(await post(buyer, '/topup', { amount: 50 }), 201)
    arrive(shut.order)
    await Payment.collection.updateOne({ order: shut.order }, { $set: { createdAt: new Date(Date.now() - 10 * 60e3) } })
    const [had] = await money(buyer)
    await checkPayments()
    assert.deepEqual(await money(buyer), [had + 50, 0])

    // A booking: pay after it is confirmed, full refund when it is cancelled
    const s = await live(seller, 'spaces')
    const b = ok(await call('POST', '/bookings', { as: lost, body: { space: s.id, mode: 'hourly', date: addDays(nowIn().date, 3), startHour: 10, endHour: 11, guests: 2 } }), 201)
    fails(await post(lost, '', { purpose: 'booking', id: b.id, method: 'wallet' }), 409, /confirms/)
    ok(await call('PATCH', `/bookings/${b.id}`, { as: seller, body: { status: 'confirmed' } }))
    assert.equal(ok(await call('GET', '/bookings/mine', { as: lost }))[0].canPay, true)
    fails(await post(won, '', { purpose: 'booking', id: b.id, method: 'wallet' }), 404)
    const before = await money(lost)
    ok(await post(lost, '', { purpose: 'booking', id: b.id, method: 'wallet' }), 201)
    assert.deepEqual([(await money(lost))[0], (await money(seller))[1]], [before[0] - 500, 500])
    const cancel = await Promise.all([1, 2].map(() => call('PATCH', `/bookings/${b.id}`, { as: lost, body: { status: 'cancelled' } })))
    assert.deepEqual(cancel.map((x) => x.status).sort(), [200, 409])
    assert.deepEqual([await money(lost), (await money(seller))[1]], [before, 0])

    // Play money stays apart from real money, and adding real money needs the switch
    ok(await call('POST', '/admin/services/payments', { as: boss, body: { ...keys, key: 'rzp_live_abcdefgh1234' } }))
    assert.deepEqual([await money(seller), await money(buyer)], [[0, 0], [0, 0]])
    fails(await post(buyer, '/topup', { amount: 50 }), 409, /switched on/)

    // Every wallet equals the sum of its history, and all money that came in is still somewhere
    const sums = await Entry.aggregate([{ $group: { _id: { u: '$user', m: '$mode' }, n: { $sum: '$amount' } } }])
    for (const x of await Wallet.find().lean()) assert.equal(sums.find((y) => y._id.u.equals(x.user) && y._id.m === x.mode)?.n ?? 0, x.balance + x.held)
    const total = (await Wallet.find({ mode: 'test' }).lean()).reduce((n, x) => n + x.balance + x.held, 0)
    assert.equal(total, 600 + 600 + 600 + 50)
  } finally {
    globalThis.fetch = real
    await removeService('payments')
    assert.equal(config.hasPay, false)
  }
})

test('before email is set up, only the owner gets a code, in the server log', async () => {
  const print = console.log
  const lines = []
  const from = (email) => new Promise((resolve, reject) => {
    const q = request('http://127.0.0.1:4099/api/auth/forgot', { method: 'POST', headers: { 'Content-Type': 'application/json', Host: 'api.example.com' } }, async (res) => {
      let text = ''
      for await (const part of res) text += part
      resolve({ status: res.statusCode, text })
    }).on('error', reject)
    q.end(JSON.stringify({ email }))
  })
  await Otp.deleteMany({ email: 'powner@example.com' })
  console.log = (...a) => lines.push(a.join(' '))
  let owner, other
  try { owner = await from('powner@example.com'); other = await from('ptunnel@example.com') } finally { console.log = print }
  assert.equal(other.status, 503)
  assert.equal(owner.status, 200)
  assert.equal(JSON.parse(owner.text).inLog, true)
  assert.doesNotMatch(owner.text, /\d{6}/)
  assert.equal(lines.filter((l) => /\d{6}/.test(l)).length, 1)
  ok(await call('POST', '/auth/reset', { body: { email: 'powner@example.com', code: lines.join().match(/\d{6}/)[0], password: 'owner password' } }))
})

/** An approved listing by \`who\`. */
async function live(who, kind = 'products', extra) {
  const l = ok(await call('POST', `/${kind}`, { as: who, body: (kind === 'spaces' ? place : item)([await upload(who, kind)], extra) }), 201)
  ok(await call('PATCH', `/admin/${kind}/${l.id}`, { as: admin, body: { status: 'approved' } }))
  return l
}

test('universities: the national list loads and is easy to search', async () => {
  const { loadUniversities, ensureUniversities } = await import('../src/lib/universities.js')
  const n = await loadUniversities()
  assert.ok(n > 1300)
  await University.updateOne({ _id: 'iit-delhi' }, { name: 'IIT Delhi (edited)' })
  await loadUniversities()
  await ensureUniversities()
  assert.equal((await University.findById('iit-delhi')).name, 'IIT Delhi (edited)')
  const find = async (q) => ok(await call('GET', `/universities?limit=5&q=${encodeURIComponent(q)}`)).items.map((x) => x.id)
  assert.equal((await find('iit bom'))[0], 'iit-bombay')
  assert.equal((await find('Lpu'))[0], 'lpu')
  assert.match((await find('ignou'))[0], /indira-gandhi-national-open/)
  assert.match((await find('BHU'))[0], /banaras-hindu/)
  assert.deepEqual(await find('zzzz no such place'), [])
  assert.equal(ok(await call('GET', '/universities/jnu')).city, 'New Delhi')
  fails(await call('GET', '/universities/nope'), 404)
  // A listing at any of them shows up for buyers there, and moves that campus to the top of the list.
  const u = await join('uni')
  await live(u, 'products', { university: 'jnu' })
  assert.equal(ok(await call('GET', '/products?university=jnu')).total, 1)
  assert.ok((await find('')).slice(0, 2).includes('jnu') || ok(await call('GET', '/universities?limit=3')).items.some((x) => x.id === 'jnu'))
})

test('chat: buyer and seller talk, strangers cannot look in, blocking works', async () => {
  const [seller, buyer, other] = [await join('cs'), await join('cb'), await join('co')]
  const p = await live(seller)
  const start = (as, body) => call('POST', '/chats', { as, body: { kind: 'products', listing: p.id, text: 'Is this available?', ...body } })
  fails(await call('POST', '/chats', { body: { kind: 'products', listing: p.id, text: 'x' } }), 401)
  fails(await start(seller), 400, /own listing/)
  fails(await start(buyer, { text: '   ' }), 422)
  const [a, b] = await Promise.all([start(buyer), start(buyer, { text: 'Hello?' })])
  assert.equal(ok(a, 201).id, ok(b, 201).id) // one conversation, even when started twice at once
  const { id } = a.data
  fails(await call('GET', `/chats/${id}`, { as: other }), 404)
  fails(await call('POST', `/chats/${id}/messages`, { as: other, body: { text: 'hi' } }), 404)

  const row = ok(await call('GET', '/chats?section=campus', { as: seller })).items[0]
  assert.deepEqual([row.unread, row.role, row.other.name, row.other.phone, row.other.email], [2, 'owner', 'Person cb', undefined, undefined])
  assert.equal(ok(await call('GET', '/chats?section=spaces', { as: seller })).total, 0)
  assert.equal(ok(await call('GET', '/me/counts', { as: seller })).campus.messages, 1)
  ok(await call('POST', `/chats/${id}/read`, { as: seller }))
  assert.equal(ok(await call('GET', '/me/counts', { as: seller })).campus.messages, 0)
  ok(await call('POST', `/chats/${id}/messages`, { as: seller, body: { text: 'Yes <b>it is</b>' } }), 201)
  const c = ok(await call('GET', `/chats/${id}`, { as: buyer }))
  assert.equal(c.messages.length, 3)
  assert.equal(c.messages.at(-1).text, 'Yes <b>it is</b>')
  assert.equal(c.unread, 1)

  fails(await call('GET', `/admin/chats/${id}`, { as: admin }), 404) // private until someone reports it
  ok(await call('POST', `/chats/${id}/report`, { as: buyer, body: { reason: 'Scam' } }))
  fails(await call('GET', '/admin/chats', { as: buyer }), 403)
  assert.equal(ok(await call('GET', '/admin/chats', { as: admin })).items.find((x) => x.id === id).reports[0].reason, 'Scam')
  assert.equal(ok(await call('GET', `/admin/chats/${id}`, { as: admin })).messages.length, 3)
  ok(await call('POST', `/admin/chats/${id}/clear`, { as: admin }))
  fails(await call('GET', `/admin/chats/${id}`, { as: admin }), 404)

  ok(await call('POST', `/chats/${id}/block`, { as: buyer, body: { blocked: true } }))
  fails(await call('POST', `/chats/${id}/messages`, { as: seller, body: { text: 'Hey' } }), 403)
  fails(await call('POST', `/chats/${id}/messages`, { as: buyer, body: { text: 'Hey' } }), 403, /Unblock/)
  ok(await call('POST', `/chats/${id}/block`, { as: buyer, body: { blocked: false } }))
  ok(await call('POST', `/chats/${id}/messages`, { as: seller, body: { text: 'Hey' } }), 201)

  for (let i = 0; i < 45; i++) ok(await call('POST', `/chats/${id}/messages`, { as: i % 2 ? buyer : seller, body: { text: `m${i}` } }), 201)
  const page = ok(await call('GET', `/chats/${id}`, { as: buyer }))
  assert.deepEqual([page.messages.length, page.more], [40, true])
  const older = ok(await call('GET', `/chats/${id}?before=${page.messages[0].id}`, { as: buyer }))
  assert.deepEqual([older.messages.length, older.more], [9, false])
})

test('live updates reach the other person and stop when access is taken away', async () => {
  const [seller, buyer] = [await join('ls'), await join('lb')]
  const p = await live(seller)
  fails(await call('GET', '/me/events'), 401)
  const res = await fetch(`${API}/me/events`, { headers: { Authorization: `Bearer ${seller.token}` } })
  const reader = res.body.getReader()
  let text = ''
  const until = async (re) => { while (!re.test(text)) { const { done, value } = await reader.read(); if (done) return false; text += new TextDecoder().decode(value) } return true }
  assert.ok(await until(/hello/))
  const { id } = ok(await call('POST', '/chats', { as: buyer, body: { kind: 'products', listing: p.id, text: 'Hi' } }), 201)
  assert.ok(await until(new RegExp(`"type":"message","chat":"${id}"`)))
  ok(await call('PATCH', `/admin/users/${seller.id}`, { as: admin, body: { status: 'blocked' } }))
  assert.equal(await until(/never sent/), false) // the stream was closed
  fails(await call('POST', `/chats/${id}/messages`, { as: buyer, body: { text: 'Still there?' } }), 403)
})

test('reviews: only the guest, only after a confirmed booking has ended, once', async () => {
  const [host, guest] = [await join('rh'), await join('rg')]
  const s = await live(host, 'spaces')
  const day = addDays(nowIn().date, 3)
  const b = ok(await call('POST', '/bookings', { as: guest, body: { space: s.id, mode: 'hourly', date: day, startHour: 10, endHour: 12, guests: 2 } }), 201)
  assert.match(ok(await call('GET', '/me/notifications?section=spaces', { as: host })).items[0].text, /asked to book/)
  // The host may write first here, because there is a booking.
  ok(await call('POST', '/chats', { as: host, body: { kind: 'spaces', listing: s.id, guest: guest.id, text: 'How many people?' } }), 201)
  fails(await call('POST', '/chats', { as: host, body: { kind: 'spaces', listing: s.id, guest: admin.id, text: 'Hi' } }), 400)
  ok(await call('PATCH', `/bookings/${b.id}`, { as: host, body: { status: 'confirmed' } }))
  const review = (as, body = { stars: 4, text: 'Bright and clean.' }) => call('POST', `/bookings/${b.id}/review`, { as, body })
  fails(await review(guest), 409, /after your booking/)
  await Booking.updateOne({ _id: b.id }, { date: addDays(nowIn().date, -1), lastDate: addDays(nowIn().date, -1) })
  assert.equal(ok(await call('GET', '/bookings/mine', { as: guest }))[0].canReview, true)
  fails(await review(host), 404)
  fails(await review(guest, { stars: 6 }), 422)
  const both = await Promise.all([review(guest), review(guest)])
  assert.deepEqual(both.map((x) => x.status).sort(), [201, 409])
  const seen = ok(await call('GET', `/spaces/${s.id}`))
  assert.deepEqual([seen.rating, seen.reviewCount], [4, 1])
  const [r] = ok(await call('GET', `/spaces/${s.id}/reviews`)).items
  assert.equal(r.text, 'Bright and clean.')
  const person = ok(await call('GET', `/people/${host.id}`))
  assert.deepEqual([person.rating, person.spaces.length, person.phone, person.email], [4, 1, undefined, undefined])
  fails(await call('DELETE', `/admin/reviews/${r.id}`, { as: guest }), 403)
  ok(await call('DELETE', `/admin/reviews/${r.id}`, { as: admin }))
  assert.equal(ok(await call('GET', `/spaces/${s.id}`)).reviewCount, 0)
})

test('account: notifications, saved items, password change and deletion', async () => {
  const u = await join('acc', { university: undefined }) // signing up without a university is fine
  assert.equal(ok(await call('GET', '/auth/me', { as: u })).university, null)
  const p = await live(u)
  const news = ok(await call('GET', '/me/notifications?section=campus', { as: u })).items
  assert.match(news[0].text, /is live/)
  assert.equal(ok(await call('GET', '/me/counts', { as: u })).campus.notifications, 1)
  ok(await call('POST', '/me/notifications/read', { as: u, body: { section: 'campus' } }))
  assert.equal(ok(await call('GET', '/me/counts', { as: u })).campus.notifications, 0)
  ok(await call('PUT', '/me/saved', { as: u, body: { products: [p.id, p.id], spaces: [] } }))
  assert.deepEqual(ok(await call('GET', '/me/saved', { as: u })), { products: [p.id], spaces: [] })

  fails(await call('POST', '/me/password', { as: u, body: { current: 'wrong one', password: 'brand new pass' } }), 403)
  const { token } = ok(await call('POST', '/me/password', { as: u, body: { current: 'correct horse', password: 'brand new pass' } }))
  fails(await call('GET', '/auth/me', { as: u }), 401)
  ok(await call('GET', '/auth/me', { as: token }))

  const host = await join('ah')
  const s = await live(host, 'spaces')
  const b = ok(await call('POST', '/bookings', { as: token, body: { space: s.id, mode: 'daily', date: addDays(nowIn().date, 2), days: 1, guests: 1, note: 'My private note' } }), 201)
  fails(await call('POST', '/me/delete', { as: token, body: { password: 'nope nope' } }), 403)
  ok(await call('POST', '/me/delete', { as: token, body: { password: 'brand new pass' } }))
  fails(await call('GET', '/auth/me', { as: token }), 401)
  fails(await call('POST', '/auth/login', { body: { email: u.email, password: 'brand new pass' } }), 401)
  fails(await call('GET', `/products/${p.id}`), 404)
  fails(await call('GET', `/people/${u.id}`), 404)
  const [left] = ok(await call('GET', '/bookings/requests', { as: host }))
  assert.deepEqual([left.id, left.status, left.guestInfo.name, left.note], [b.id, 'cancelled', 'Deleted user', ''])
  assert.ok(!ok(await call('GET', '/admin/users?q=Deleted', { as: admin })).items.some((x) => x.id === u.id))
  fails(await call('PATCH', `/admin/users/${u.id}`, { as: admin, body: { status: 'active' } }), 409)
  await Otp.deleteMany({ email: u.email })
  await join('acc') // the address is free again
})
