// Demo listings for `npm run seed -- --demo`. Everything here is fictional; the +91 00000 numbers are not dialable on purpose.
const ph = (id) => `https://images.unsplash.com/photo-${id}`
const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString()

const UNIS = [
  ['iit-delhi', 'IIT Delhi', 'New Delhi'], ['du', 'University of Delhi', 'New Delhi'], ['jnu', 'Jawaharlal Nehru University', 'New Delhi'],
  ['iit-bombay', 'IIT Bombay', 'Mumbai'], ['bits-pilani', 'BITS Pilani', 'Pilani'], ['christ', 'Christ University', 'Bengaluru'],
  ['vit', 'VIT Vellore', 'Vellore'], ['srm', 'SRM Institute', 'Chennai'], ['manipal', 'Manipal University', 'Manipal'],
  ['sppu', 'Savitribai Phule Pune University', 'Pune'], ['jadavpur', 'Jadavpur University', 'Kolkata'], ['lpu', 'Lovely Professional University', 'Phagwara'],
]

const PEOPLE = [
  ['Ishaan Mehta', 'iit-delhi'], ['Ananya Rao', 'iit-delhi'], ['Kabir Sethi', 'iit-delhi'], ['Meera Nair', 'du'], ['Zoya Khan', 'iit-bombay'],
  ['Rohan Das', 'jadavpur'], ['Tanvi Joshi', 'sppu'], ['Arjun Pillai', 'vit'], ['Simran Gill', 'lpu'], ['Dev Kapoor', null], ['Nisha Fernandes', null], ['Vikram Shetty', null], ['Farhan Ali', null],
]

// [title, category, price, original price, condition, photos, pickup, description]
const ITEMS = [
  ['MacBook Air M1, 8 GB / 256 GB', 'electronics', 46500, 92900, 'good', ['1517336714731-489689fd1ca8', '1593642632559-0c6d3fc62b89'], 'Hostel gate', 'Battery health is 88%. One small dent near the charging port, screen is spotless. Comes with the original charger and a sleeve.'],
  ['Hero Sprint cycle, 21 gears', 'vehicles', 4800, 11500, 'good', ['1485965120184-e220f721d03e', '1571068316344-75bc76f77890'], 'Cycle stand near the library', 'New brake pads and tyres put in last month. Lock included. Selling because I graduate in January.'],
  ['Symphony 22 L room cooler', 'coolers', 2900, 6400, 'good', [], 'Boys hostel, block C', 'Two summers old and cools a single room well. Pads changed this year. Bring a friend, it is awkward to carry alone.'],
  ['Study chair with cushioned seat', 'furniture', 1800, 4200, 'like-new', ['1580480055273-228ff5388ef8'], 'Faculty housing', 'Used for one semester. Swivels smoothly, no stains.'],
  ['Semester 3 textbook set, 7 books', 'books', 950, 3600, 'good', ['1497633762265-9d179a990aa6'], 'Central library', 'Maths, physics and signals. Some pencil notes in the margins, no torn pages.'],
  ['Over-ear wireless headphones', 'electronics', 2200, 5990, 'like-new', ['1505740420928-5e560c06d30e'], 'Main canteen', 'About 30 hours on one charge. Box and cable included.'],
  ['Casio-style desk calculator', 'books', 250, 650, 'good', ['1587145820266-a5951ee6f620'], 'Commerce block', 'Works fine on solar and battery. Good for accounts papers.'],
  ['Compact fridge, 90 L', 'hostel', 6500, 13900, 'good', ['1571175443880-49e1d25b2bc5'], 'PG near gate 3', 'Quiet, and has a small freezer. You will need an auto to move it.'],
  ['Metal desk lamp', 'hostel', 550, 1499, 'like-new', ['1507473885765-e6ed057f782c'], 'Girls hostel, block A', 'Heavy base and a fully adjustable neck. Takes a normal LED bulb, included.'],
  ['Double mattress (gadda), 6 inch', 'furniture', 2400, 7800, 'good', ['1595526114035-0d45ed16cfbf'], 'Flat opposite the metro', 'Foam mattress, always used with a cover. The photo shows it in my room; the bed is not included.'],
  ['Navy laptop backpack', 'clothing', 700, 2199, 'good', ['1553062407-98eeb64c6a62'], 'Academic block', 'Fits a 15 inch laptop. All zips work.'],
  ['Running shoes, UK 9', 'clothing', 1600, 4995, 'like-new', ['1542291026-7eec264c27ff'], 'Sports complex', 'Worn four times. They are half a size small for me.'],
  ['Acoustic guitar with bag', 'other', 3400, 7500, 'good', ['1510915361894-db8b60106cb1'], 'Music room', 'Warm sound, strings changed in November. Bag, capo and three picks included.'],
  ['Mirrorless camera with two lenses', 'electronics', 38000, 74000, 'like-new', ['1516035069371-29a1b244cc32'], 'Media lab', 'Shutter count is under 9,000. Two lenses, two batteries and a 64 GB card.'],
  ['Steel kettle', 'hostel', 380, 900, 'fair', ['1594213114663-d94db9b17125'], 'Girls hostel, block B', 'It has seen many exam nights. Still boils in four minutes.'],
  ['White shell chair', 'furniture', 1200, 2999, 'good', ['1505843490538-5133c6c7d0e1'], 'Off-campus flat', 'Wooden legs, wipes clean. I have two; the price is for one.'],
  ['Slim wireless keyboard', 'electronics', 1500, 3999, 'good', ['1587829741301-dc798b83add3'], 'CS department', 'Pairs with a phone or a laptop. Recharges by cable.'],
  ['Startup and design reads, 8 books', 'books', 1400, 4200, 'like-new', ['1512820790803-83ca734da794'], 'Incubation centre', 'All read once. I would rather sell them as a set.'],
  ['Grey college hoodie, size M', 'clothing', 450, 1299, 'good', ['1556821840-3a63f95609a7'], 'Main gate', 'Washed and ready. Slightly oversized fit.'],
  ['27 inch all-in-one desktop', 'electronics', 41000, 118000, 'good', ['1527443224154-c4a3942d3acf'], 'Architecture studio', 'Great screen for CAD and Photoshop. Selling because I moved to a laptop.'],
]

const ALL_WEEK = [0, 1, 2, 3, 4, 5, 6]
// [title, category, city, area, hourly, daily, capacity, amenities, photos, days, open, close, description, rules]
const SPACES = [
  ['The Quiet Room podcast studio', 'podcast', 'New Delhi', 'Hauz Khas', 900, 6000, 4, ['Air conditioning', 'Wi-Fi', 'Sound system', 'Power backup'], ['1590602847861-f357a9332bbc', '1598488035139-bdbb2231ce04'], ALL_WEEK, 9, 22, 'A treated room with four broadcast mics on arms. Bring a memory card and leave with clean audio.', ['No food inside the studio', 'Arrive 10 minutes early for set-up']],
  ['White cyclorama photo studio', 'studio', 'Mumbai', 'Andheri East', 1500, 10500, 15, ['Lighting kit', 'Changing room', 'Parking', 'Power backup'], ['1471341971476-ae15ff5dd4ea'], [1, 2, 3, 4, 5, 6], 8, 21, 'A white curve wall, softboxes and a full lighting rig. Suits fashion, products and reels.', ['Shoe covers on the white floor', 'Paint touch-ups are charged at cost']],
  ['Courtyard pool with sun deck', 'pool', 'Bengaluru', 'Whitefield', 2200, null, 12, ['Changing room', 'Washroom', 'Parking', 'Drinking water'], ['1576013551627-0cc20b96c2a7'], ALL_WEEK, 7, 19, 'A private garden pool that sits empty on most days. Shallow end is 3.5 ft, deep end 5.5 ft.', ['Swimwear only in the pool', 'No glass near the water', 'Children need an adult with them']],
  ['Terrace above the bay', 'rooftop', 'Goa', 'Dona Paula', 1200, 8000, 20, ['Natural light', 'Washroom', 'Drinking water'], ['1533105079780-92b9be482077'], ALL_WEEK, 6, 20, 'Whitewashed walls, bougainvillea and an open sea view. The light is best before 9 am and after 4 pm.', ['No loud music after 7 pm', 'No drones']],
  ['Rose garden walk', 'garden', 'New Delhi', 'Chhatarpur', 1000, 7000, 40, ['Parking', 'Washroom', 'Natural light'], ['1585320806297-9794b3e4eeae', '1558904541-efa843a96f01'], ALL_WEEK, 7, 18, 'A gravel path under climbing roses, with a lawn at the end. Popular for pre-wedding shoots and small picnics.', ['Do not pick the flowers', 'Take your rubbish with you']],
  ['Daylight kitchen for food shoots', 'kitchen', 'Mumbai', 'Bandra West', 1100, 7500, 6, ['Natural light', 'Wi-Fi', 'Air conditioning', 'Drinking water'], ['1556911220-bff31c812dba'], [1, 2, 3, 4, 5], 9, 18, 'A working home kitchen with white counters and a gas hob. Props and plates are on the open shelf.', ['Clean up before you leave', 'No deep frying']],
  ['Boardroom for 18 with a view', 'meeting', 'Bengaluru', 'Indiranagar', 1300, 8500, 18, ['Projector', 'Wi-Fi', 'Air conditioning', 'Lift access', 'Parking'], ['1431540015161-0bf868a2d407', '1497366754035-f200968a6e72'], [1, 2, 3, 4, 5], 8, 20, 'A long table, a projector and glass on three sides. Tea and water are included.', ['Book the parking a day before']],
  ['Brick-wall movement studio', 'practice', 'Pune', 'Koregaon Park', 600, 4000, 16, ['Sound system', 'Changing room', 'Natural light', 'Drinking water'], ['1518611012118-696072aa579a'], ALL_WEEK, 6, 22, 'A sprung wooden floor and tall windows. Used by dance crews in the evening and free for most of the morning.', ['No outdoor shoes on the floor']],
  ['Resort pool, evening slots', 'pool', 'Goa', 'Candolim', 3000, null, 25, ['Changing room', 'Washroom', 'Parking', 'Sound system'], ['1571896349842-33c89424de2d', '1566073771259-6a8506099945'], ALL_WEEK, 10, 22, 'Our pool is quiet between check-out and dinner. Loungers and towels are included.', ['Swimwear only in the pool', 'No outside alcohol']],
  ['Chandelier hall for 150', 'event', 'Kolkata', 'Alipore', null, 32000, 150, ['Air conditioning', 'Sound system', 'Parking', 'Power backup'], ['1519167758481-83f550bb49b3'], ALL_WEEK, 9, 23, 'Round tables, chairs and house lighting are included. Outside caterers are welcome.', ['Music off by 10 pm', 'Decor must be removed the same night']],
  ['Pinewood workshop room', 'event', 'Bengaluru', 'Koramangala', 850, 5500, 14, ['Wi-Fi', 'Natural light', 'Projector'], ['1524758631624-e2822e304c36'], [1, 2, 3, 4, 5, 6], 9, 21, 'A light, calm room with movable chairs. Hosts sketching classes and small team offsites.', ['Return the furniture to where it was']],
]

const RESERVED = 3 // last few listings of the first campus stay pending so the admin queue has work

export function demoData() {
  const universities = UNIS.map(([id]) => ({ id }))
  const users = PEOPLE.map(([name, university], i) => ({
    id: `u${i + 1}`, name, email: `${name.split(' ')[0].toLowerCase()}@lookbuy.test`, phone: `+91 00000 000${String(i + 10)}`,
    university, role: 'user', status: i === 12 ? 'suspended' : 'active', verified: true,
    createdAt: hoursAgo([500, 290, 262, 245, 170, 168, 140, 98, 75, 74, 28, 5, 400][i]), lastLogin: hoursAgo([3, 8, 30, 12, 50, 70, 26, 90, 74, 6, 20, 4, 200][i]),
  }))
  users.push(
    { id: 'demo', name: 'Aarav Sharma', email: 'student@lookbuy.test', phone: '+91 00000 00001', university: 'iit-delhi', role: 'user', status: 'active', verified: true, createdAt: hoursAgo(320), lastLogin: hoursAgo(1) },
    { id: 'admin', name: 'Priya Menon', email: 'admin@lookbuy.test', phone: '+91 00000 00002', university: null, role: 'superadmin', status: 'active', verified: true, createdAt: hoursAgo(900), lastLogin: hoursAgo(1) },
  )

  const products = []
  universities.forEach((u, ui) => {
    const locals = users.filter((x) => x.university === u.id && x.role === 'user')
    const sellers = locals.length ? locals : [users[ui % 9]]
    ITEMS.forEach(([title, category, price, original, condition, photos, pickup, description], i) => {
      if (ui > 0 && (i * 7 + ui * 5) % 11 > 5 - (ui % 3)) return
      products.push({
        id: `p${ui + 1}${String(i + 1).padStart(2, '0')}`, kind: 'products', title, category, condition, pickup, description,
        price: Math.round((price * (1 + ((ui * 3) % 7) / 100)) / 50) * 50, originalPrice: original, negotiable: i % 3 !== 0,
        photos: photos.map(ph), video: null, university: u.id, owner: sellers[i % sellers.length].id,
        status: ui === 0 && i >= ITEMS.length - RESERVED ? 'pending' : 'approved', reason: null, sold: false, reports: [],
        createdAt: hoursAgo(2 + i * 7 + ui * 3),
      })
    })
  })
  products.find((p) => p.id === 'p113').reports.push({ reason: 'Price looks wrong', at: hoursAgo(9) })

  const hosts = ['u10', 'u11', 'u12']
  const spaces = SPACES.map(([title, category, city, area, hourlyPrice, dailyPrice, capacity, amenities, photos, openDays, openHour, closeHour, description, rules], i) => ({
    id: `s${i + 1}`, kind: 'spaces', title, category, city, area, address: `${area}, ${city}`, hourlyPrice, dailyPrice, capacity, amenities, rules,
    photos: photos.map(ph), video: null, openDays, openHour, closeHour, description,
    owner: i === 7 ? 'demo' : hosts[i % 3], status: i === SPACES.length - 1 ? 'pending' : 'approved', reason: null, reports: [], createdAt: hoursAgo(10 + i * 19),
  }))

  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const bookings = [
    { space: 's1', guest: 'demo', mode: 'hourly', date: day(2), startHour: 14, endHour: 17, days: 0, guests: 3, total: 2700, status: 'confirmed', note: 'Recording two episodes.' },
    { space: 's8', guest: 'u2', mode: 'hourly', date: day(3), startHour: 18, endHour: 20, days: 0, guests: 9, total: 1200, status: 'pending', note: 'Practice for our college fest.' },
    { space: 's8', guest: 'u3', mode: 'hourly', date: day(1), startHour: 7, endHour: 9, days: 0, guests: 4, total: 1200, status: 'confirmed', note: '' },
    { space: 's3', guest: 'u4', mode: 'hourly', date: day(4), startHour: 10, endHour: 13, days: 0, guests: 8, total: 6600, status: 'confirmed', note: '' },
  ].map((b, i) => ({ id: `b${i + 1}`, createdAt: hoursAgo(20 + i * 9), ...b }))

  return { users, products, spaces, bookings }
}
