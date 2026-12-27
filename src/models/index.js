import mongoose from 'mongoose'

const { Schema, model } = mongoose
const { ObjectId } = Schema.Types
const times = { timestamps: true }

/** _id is a readable slug because it appears in page addresses: /campus/iit-delhi */
export const University = model('University', new Schema({
  _id: String,
  name: { type: String, required: true, trim: true },
  city: { type: String, required: true, trim: true },
  state: { type: String, default: '', trim: true },
  alias: { type: String, default: '' }, // short and full names people may search by
  active: { type: Boolean, default: true },
}, times))

const user = new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  phone: { type: String, required: true },
  passwordHash: { type: String, required: true, select: false },
  university: { type: String, ref: 'University', default: null, index: true },
  role: { type: String, enum: ['user', 'admin', 'superadmin'], default: 'user' },
  status: { type: String, enum: ['active', 'suspended', 'blocked', 'deleted'], default: 'active' },
  verified: { type: Boolean, default: false },
  // Goes up when the password changes or access is taken away. Older tokens stop working at once.
  tokenVersion: { type: Number, default: 0 },
  lastLogin: Date,
  emails: { type: Boolean, default: true }, // copies of messages and booking news
  blocked: { type: [{ type: ObjectId, ref: 'User' }], default: [] },
  saved: { products: { type: [ObjectId], default: [] }, spaces: { type: [ObjectId], default: [] } },
}, times)
user.index({ createdAt: -1 })
export const User = model('User', user)

const otp = new Schema({
  email: { type: String, required: true },
  purpose: { type: String, enum: ['verify', 'reset'], required: true },
  codeHash: { type: String, required: true },
  tries: { type: Number, default: 0 },
  sentAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  // Sends in the current day-long window, to stop one address being flooded.
  windowStart: { type: Date, required: true },
  sends: { type: Number, default: 1 },
  removeAt: { type: Date, required: true },
})
otp.index({ email: 1, purpose: 1 }, { unique: true })
otp.index({ removeAt: 1 }, { expireAfterSeconds: 0 })
export const Otp = model('Otp', otp)

const listing = {
  owner: { type: ObjectId, ref: 'User', required: true, index: true },
  title: { type: String, required: true, trim: true },
  category: { type: String, required: true },
  description: { type: String, required: true },
  photos: { type: [String], default: [] },
  video: { type: String, default: null },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  reason: { type: String, default: null },
  // True while the owner is suspended or blocked.
  hidden: { type: Boolean, default: false },
  reports: { type: [{ _id: false, reason: String, by: { type: ObjectId, ref: 'User' }, at: { type: Date, default: Date.now } }], default: [] },
}

const product = new Schema({
  ...listing,
  university: { type: String, ref: 'University', required: true },
  condition: { type: String, required: true },
  price: { type: Number, required: true },
  originalPrice: { type: Number, default: null },
  negotiable: { type: Boolean, default: true },
  pickup: { type: String, required: true },
  sold: { type: Boolean, default: false },
  payment: { type: ObjectId, default: null }, // set when it was paid for on LookBuy
}, times)
product.index({ university: 1, status: 1, sold: 1, hidden: 1, createdAt: -1 })
product.index({ status: 1, createdAt: -1 })
export const Product = model('Product', product)

const space = new Schema({
  ...listing,
  city: { type: String, required: true, trim: true },
  area: { type: String, required: true, trim: true },
  address: { type: String, required: true },
  hourlyPrice: { type: Number, default: null },
  dailyPrice: { type: Number, default: null },
  basePrice: { type: Number, required: true }, // hourly if there is one, otherwise daily: used to sort
  capacity: { type: Number, required: true },
  amenities: { type: [String], default: [] },
  rules: { type: [String], default: [] },
  openDays: { type: [Number], required: true },
  openHour: { type: Number, required: true },
  closeHour: { type: Number, required: true },
  rating: { type: Number, default: 0 }, // average of its reviews
  reviewCount: { type: Number, default: 0 },
  bookingLock: { type: Number, default: 0 }, // touched inside transactions so two confirmations can't overlap
}, times)
space.index({ status: 1, hidden: 1, category: 1, createdAt: -1 })
space.index({ status: 1, hidden: 1, city: 1 })
export const Space = model('Space', space)

const booking = new Schema({
  space: { type: ObjectId, ref: 'Space', required: true },
  spaceTitle: { type: String, required: true },
  host: { type: ObjectId, ref: 'User', required: true },
  guest: { type: ObjectId, ref: 'User', required: true },
  mode: { type: String, enum: ['hourly', 'daily'], required: true },
  date: { type: String, required: true },
  lastDate: { type: String, required: true },
  days: { type: Number, default: 0 },
  startHour: Number,
  endHour: Number,
  guests: { type: Number, required: true },
  note: { type: String, default: '' },
  total: { type: Number, required: true },
  reviewed: { type: Boolean, default: false },
  askedReview: { type: Boolean, default: false },
  paid: { type: Boolean, default: false },
  payment: { type: ObjectId, default: null },
  status: { type: String, enum: ['pending', 'confirmed', 'declined', 'cancelled'], default: 'pending' },
}, times)
booking.index({ space: 1, status: 1, date: 1 })
booking.index({ guest: 1, createdAt: -1 })
booking.index({ host: 1, createdAt: -1 })
export const Booking = model('Booking', booking)

/** One per listing and interested person. `owner` is the seller or host, `guest` the other side. */
const chat = new Schema({
  kind: { type: String, enum: ['products', 'spaces'], required: true },
  listing: { type: ObjectId, required: true },
  title: { type: String, required: true },
  photo: { type: String, default: null },
  owner: { type: ObjectId, ref: 'User', required: true },
  guest: { type: ObjectId, ref: 'User', required: true },
  last: { text: String, by: ObjectId, at: Date },
  unread: { owner: { type: Number, default: 0 }, guest: { type: Number, default: 0 } },
  reports: { type: [{ _id: false, reason: String, by: { type: ObjectId, ref: 'User' }, at: { type: Date, default: Date.now } }], default: [] },
}, times)
chat.index({ listing: 1, guest: 1 }, { unique: true })
chat.index({ owner: 1, kind: 1, 'last.at': -1 })
chat.index({ guest: 1, kind: 1, 'last.at': -1 })
export const Chat = model('Chat', chat)

const message = new Schema({
  chat: { type: ObjectId, ref: 'Chat', required: true },
  by: { type: ObjectId, ref: 'User', required: true },
  text: { type: String, required: true },
  system: { type: Boolean, default: false }, // written by LookBuy, such as "Paid ₹500"
}, { timestamps: { createdAt: true, updatedAt: false } })
message.index({ chat: 1, _id: -1 })
export const Message = model('Message', message)

const notification = new Schema({
  user: { type: ObjectId, ref: 'User', required: true },
  section: { type: String, enum: ['campus', 'spaces'], required: true },
  text: { type: String, required: true },
  link: { type: String, required: true },
  read: { type: Boolean, default: false },
}, { timestamps: { createdAt: true, updatedAt: false } })
notification.index({ user: 1, section: 1, _id: -1 })
notification.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 })
export const Notification = model('Notification', notification)

/** Written by a guest after their booking has ended, once per booking. */
const review = new Schema({
  booking: { type: ObjectId, ref: 'Booking', required: true, unique: true },
  space: { type: ObjectId, ref: 'Space', required: true },
  by: { type: ObjectId, ref: 'User', required: true },
  stars: { type: Number, required: true, min: 1, max: 5 },
  text: { type: String, default: '' },
}, { timestamps: { createdAt: true, updatedAt: false } })
review.index({ space: 1, _id: -1 })
export const Review = model('Review', review)

/** One row per file. Listings may only use files their owner uploaded; unused ones are cleaned up. */
const upload = new Schema({
  key: { type: String, required: true, unique: true },
  url: { type: String, required: true, unique: true },
  owner: { type: ObjectId, ref: 'User', required: true },
  folder: { type: String, enum: ['products', 'spaces'], required: true },
  contentType: { type: String, required: true },
  size: { type: Number, required: true },
  used: { type: Boolean, default: false },
}, times)
upload.index({ used: 1, createdAt: 1 })
export const Upload = model('Upload', upload)

const choice = { _id: false, value: String, label: String, active: { type: Boolean, default: true } }
/** One document, _id "site". Missing parts fall back to the defaults in lib/settings.js. */
export const Setting = model('Setting', new Schema({
  _id: { type: String, default: 'site' },
  announcement: { type: { _id: false, text: String, on: Boolean }, default: undefined },
  support: { type: { _id: false, email: String, phone: String }, default: undefined },
  signupsOpen: Boolean,
  approval: { type: { _id: false, products: Boolean, spaces: Boolean }, default: undefined },
  productCategories: { type: [choice], default: undefined },
  spaceCategories: { type: [choice], default: undefined },
  amenities: { type: [String], default: undefined },
}, times))

/** One per person and kind of money, _id "<user>:<live or test>". Changed only by lib/pay.js. Whole rupees. */
export const Wallet = model('Wallet', new Schema({
  _id: String,
  user: { type: ObjectId, ref: 'User', required: true },
  mode: { type: String, enum: ['live', 'test'], required: true },
  balance: { type: Number, default: 0, min: 0 },
  held: { type: Number, default: 0, min: 0 }, // earned, but the buyer has not confirmed yet
}, times))

/** The history of a wallet. Never edited; the amounts add up to balance + held. */
const entry = new Schema({
  user: { type: ObjectId, ref: 'User', required: true },
  mode: { type: String, required: true },
  kind: { type: String, enum: ['topup', 'sale', 'purchase', 'refund', 'withdrawal'], required: true },
  amount: { type: Number, required: true },
  text: { type: String, required: true },
  payment: ObjectId,
  withdrawal: ObjectId,
}, { timestamps: { createdAt: true, updatedAt: false } })
entry.index({ user: 1, mode: 1, _id: -1 })
export const Entry = model('Entry', entry)

/** created: not paid yet. held: paid, waiting for the buyer. problem: reported. done: the seller has it. */
const payment = new Schema({
  user: { type: ObjectId, ref: 'User', required: true },
  seller: { type: ObjectId, ref: 'User' },
  mode: { type: String, enum: ['live', 'test'], required: true },
  purpose: { type: String, enum: ['topup', 'product', 'booking'], required: true },
  method: { type: String, enum: ['razorpay', 'wallet'], required: true },
  kind: { type: String, enum: ['products', 'spaces'] },
  listing: ObjectId,
  booking: ObjectId,
  title: { type: String, required: true },
  amount: { type: Number, required: true, min: 1 },
  status: { type: String, enum: ['created', 'held', 'problem', 'done', 'refunded'], default: 'created' },
  order: String, // at Razorpay
  razorpayId: String,
  paidAt: Date,
  releaseAt: Date,
  problem: String,
  chat: ObjectId,
}, times)
payment.index({ order: 1 }, { unique: true, partialFilterExpression: { order: { $type: 'string' } } })
payment.index({ user: 1, status: 1 })
payment.index({ seller: 1, status: 1 })
payment.index({ status: 1, releaseAt: 1 })
export const Payment = model('Payment', payment)

const withdrawal = new Schema({
  user: { type: ObjectId, ref: 'User', required: true },
  mode: { type: String, enum: ['live', 'test'], required: true },
  amount: { type: Number, required: true, min: 1 },
  to: { type: String, required: true }, // shortened, safe to show
  sealed: { type: String, default: null }, // full UPI ID or bank account, encrypted; removed once it is dealt with
  status: { type: String, enum: ['pending', 'paid', 'rejected'], default: 'pending' },
  reference: String,
  reason: String,
}, times)
withdrawal.index({ status: 1, _id: 1 })
withdrawal.index({ user: 1, _id: -1 })
export const Withdrawal = model('Withdrawal', withdrawal)

/** Service keys saved in the panel, encrypted by lib/services.js. _id is the service. */
export const ServiceKey = model('ServiceKey', new Schema({ _id: { type: String, enum: ['email', 'storage', 'payments'] }, sealed: { type: String, required: true } }, times))

/** What admins did. Only ever added to: there is no route that edits or deletes these. */
const adminLog = new Schema({
  by: { type: ObjectId, ref: 'User', required: true },
  byName: { type: String, required: true },
  text: { type: String, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } })
adminLog.index({ createdAt: -1 })
export const AdminLog = model('AdminLog', adminLog)

/** One-shot alerts for people waiting on items at an empty campus. */
const campusAlert = new Schema({
  university: { type: String, ref: 'University', required: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  user: { type: ObjectId, ref: 'User', default: null },
}, { timestamps: { createdAt: true, updatedAt: false } })
campusAlert.index({ university: 1, email: 1 }, { unique: true })
export const CampusAlert = model('CampusAlert', campusAlert)
