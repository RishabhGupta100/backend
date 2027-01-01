import mongoose from 'mongoose';
import { ROLES } from '../lib/roles.js';
import { DEFAULT_TIMEZONE } from '../lib/dates.js';
import { searchTerms } from '../lib/names.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;
const timestamps = { timestamps: true };

const pointSchema = new Schema({ type: { type: String, enum: ['Point'], required: true }, coordinates: { type: [Number], required: true } }, { _id: false });

/** What a user has now. Name and length are copied, so later changes to the plan do not rewrite what was bought. */
const userPlanSchema = new Schema(
  {
    plan: { type: ObjectId, ref: 'Plan', required: true },
    name: { type: String, required: true },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    source: { type: String, enum: ['payment', 'free', 'admin'], required: true },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    businessName: { type: String, default: '' },
    businessType: { type: String, enum: ['clinic', 'pharmacy', 'nursing_home', 'lab', 'home', 'other'], default: 'clinic' },
    phone: { type: String, default: '' },
    passwordHash: { type: String, required: true, select: false },
    tokenVersion: { type: Number, default: 0 },
    status: { type: String, enum: ['active', 'suspended'], default: 'active' },
    emailVerified: { type: Boolean, default: false },
    code: { type: { purpose: String, hash: String, expiresAt: Date, attempts: Number, sentAt: Date, lockedUntil: Date, pendingEmail: String }, select: false, _id: false },
    timezone: { type: String, default: DEFAULT_TIMEZONE },
    reminders: {
      daysBefore: { type: [Number], default: [7] },
      email: { type: Boolean, default: true },
    },
    scanUsage: { month: { type: String, default: '' }, count: { type: Number, default: 0 } },
    lastSeenAt: Date,
    plan: { type: userPlanSchema, default: undefined },
    // Other addresses that get the reminders too. Each was confirmed with a code.
    extraEmails: { type: [String], default: undefined },
    whatsapp: { on: { type: Boolean, default: false }, number: { type: String, default: '' } },
    // Payments already turned into plan time, so none counts twice.
    paidFor: { type: [ObjectId], default: undefined, select: false },
    // Set while a checkout is being prepared, so two taps cannot make two.
    checkoutLock: { type: Date, select: false },
    // What the public may see of this store in medicine search. Hidden until the owner saves a complete store address or turns it on.
    store: {
      visible: { type: Boolean, default: false },
      name: { type: String, default: '' },
      address: { type: String, default: '' },
      city: { type: String, default: '' },
      pincode: { type: String, default: '' },
      phone: { type: String, default: '' },
      location: { type: pointSchema, default: undefined },
      locatedBy: { type: String, enum: ['', 'address', 'area', 'pin'], default: '' },
    },
  },
  timestamps,
);
userSchema.index({ createdAt: -1 });
userSchema.index({ 'plan.plan': 1 });
userSchema.index({ 'store.location': '2dsphere' });
userSchema.index({ 'store.visible': 1 }, { partialFilterExpression: { 'store.visible': true } });

const medicineSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    name: { type: String, required: true },
    composition: { type: String, default: '' },
    form: { type: String, default: 'other' },
    manufacturer: { type: String, default: '' },
    batchNo: { type: String, default: '' },
    manufactureDate: { type: String, default: null },
    manufacturePrecision: { type: String, enum: ['day', 'month'], default: 'month' },
    expiryDate: { type: String, required: true },
    expiryPrecision: { type: String, enum: ['day', 'month'], default: 'month' },
    quantity: { type: Number, required: true, min: 0 },
    unit: { type: String, default: 'strips' },
    mrp: { type: Number, default: null },
    supplier: { type: String, default: '' },
    location: { type: String, default: '' },
    notes: { type: String, default: '' },
    images: [{ type: ObjectId, ref: 'Image' }],
    source: { type: String, enum: ['agent', 'scan', 'manual'], default: 'manual' },
    status: { type: String, enum: ['active', 'finished'], default: 'active' },
    reminderDays: { type: Number, default: null },
    snoozedUntil: { type: String, default: null },
    // Normalised words of the name and composition, for public search.
    searchTerms: { type: [String], default: undefined },
  },
  timestamps,
);
medicineSchema.index({ user: 1, status: 1, expiryDate: 1 });
medicineSchema.index({ searchTerms: 1, user: 1 });
medicineSchema.pre('save', function keepSearchable() {
  if (['name', 'composition', 'form'].some((path) => this.isModified(path)) || !this.searchTerms) this.searchTerms = searchTerms(this);
});

const imageSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true, index: true },
    data: { type: Buffer, required: true },
    attached: { type: Boolean, default: false },
  },
  timestamps,
);
// Photos from scans that were never saved are removed after a day.
imageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86_400, partialFilterExpression: { attached: false } });

const scanSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true, index: true },
    model: String,
    ok: Boolean,
    autoSaved: { type: Boolean, default: false },
    usedSecondModel: { type: Boolean, default: false },
    lowConfidence: { type: Boolean, default: false },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    error: String,
  },
  { ...timestamps, suppressReservedKeysWarning: true },
);
scanSchema.index({ createdAt: -1 });

const notificationSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    medicine: { type: ObjectId, ref: 'Medicine', required: true },
    // One notification per medicine, expiry date and stage, however often the job runs.
    key: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['expiring', 'expired'], required: true },
    medicineName: String,
    expiryDate: String,
    daysLeft: Number,
    readAt: { type: Date, default: null },
    email: {
      status: { type: String, enum: ['pending', 'sending', 'sent', 'failed', 'skipped'], default: 'pending' },
      batch: String,
      claimedAt: Date,
      attempts: { type: Number, default: 0 },
    },
    whatsapp: {
      status: { type: String, enum: ['pending', 'sending', 'sent', 'failed', 'skipped'], default: 'skipped' },
      batch: String,
      claimedAt: Date,
      attempts: { type: Number, default: 0 },
    },
  },
  timestamps,
);
notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ medicine: 1 });

const adminSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    role: { type: String, enum: Object.keys(ROLES), default: 'admin', required: true },
    status: { type: String, enum: ['active', 'suspended'], default: 'active' },
    passwordHash: { type: String, required: true, select: false },
    mustChangePassword: { type: Boolean, default: false },
    tokenVersion: { type: Number, default: 0 },
    lastLoginAt: Date,
  },
  timestamps,
);

const integrationSchema = new Schema(
  {
    provider: { type: String, required: true, unique: true },
    enabled: { type: Boolean, default: true },
    settings: { type: Object, default: {} },
    secret: { type: String, default: null, select: false },
    secretHint: { type: String, default: '' },
    lastCheck: { type: { ok: Boolean, message: String, at: Date }, _id: false },
  },
  { ...timestamps, minimize: false },
);

export const PLAN_MONTHS = [1, 3, 6, 12];
/** The shelf page lists this many medicines, so no shelf can hold more. */
export const MAX_SHELF = 2000;
// What a plan allows. reminderEmails counts the account's own address.
const allowances = (shelfLimit) => ({
  shelfLimit: { type: Number, default: shelfLimit },
  reminderEmails: { type: Number, default: 1 },
  whatsapp: { type: Boolean, default: false },
});
/** One document, 'free': what people without a plan may do. */
const allowanceSchema = new Schema({ _id: String, ...allowances(50) }, timestamps);
const planSchema = new Schema(
  {
    name: { type: String, required: true },
    description: { type: String, default: '' },
    features: { type: [String], default: [] },
    badge: { type: String, default: '' },
    // One entry for each length the plan is sold for. Amounts are in rupees, for the whole period.
    prices: [{ _id: false, months: { type: Number, enum: PLAN_MONTHS, required: true }, price: { type: Number, required: true, min: 0 }, oldPrice: { type: Number, default: null } }],
    active: { type: Boolean, default: false },
    position: { type: Number, default: 1 },
    ...allowances(MAX_SHELF),
  },
  timestamps,
);
// "Gold" and "gold" are the same plan.
planSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

const couponSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    type: { type: String, enum: ['percent', 'amount'], required: true },
    // Percent, or rupees. The other amounts are rupees too.
    value: { type: Number, required: true },
    maxDiscount: { type: Number, default: null },
    minAmount: { type: Number, default: null },
    // Empty lists mean every plan and every length.
    plans: [{ type: ObjectId, ref: 'Plan' }],
    months: { type: [Number], default: [] },
    endsOn: { type: String, default: null },
    maxUses: { type: Number, default: null },
    perUser: { type: Number, default: 1 },
    active: { type: Boolean, default: true },
    // Paid orders, plus the ones being paid right now.
    used: { type: Number, default: 0 },
  },
  timestamps,
);

const paymentSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    plan: { type: ObjectId, ref: 'Plan', required: true },
    planName: { type: String, required: true },
    months: { type: Number, required: true },
    // In paise, as Razorpay counts.
    listAmount: { type: Number, required: true },
    amount: { type: Number, required: true },
    coupon: { type: ObjectId, ref: 'Coupon', default: null },
    couponCode: { type: String, default: '' },
    couponHeld: { type: Boolean, default: false },
    status: { type: String, enum: ['pending', 'paid', 'expired', 'cancelled', 'failed'], default: 'pending' },
    // True once the plan time was given for it.
    granted: { type: Boolean, default: false },
    linkId: { type: String, default: null },
    razorpayPaymentId: { type: String, default: '' },
    paidAt: { type: Date, default: null },
  },
  timestamps,
);
paymentSchema.index({ user: 1, createdAt: -1 });
paymentSchema.index({ status: 1, granted: 1 });

const auditSchema = new Schema(
  {
    admin: { type: ObjectId, ref: 'Admin' },
    adminEmail: String,
    action: { type: String, required: true },
    target: String,
    details: String,
    ip: String,
  },
  timestamps,
);
auditSchema.index({ createdAt: -1 });

export const User = model('User', userSchema);
export const Medicine = model('Medicine', medicineSchema);
export const Image = model('Image', imageSchema);
export const Scan = model('Scan', scanSchema);
export const Notification = model('Notification', notificationSchema);
export const Admin = model('Admin', adminSchema);
export const Integration = model('Integration', integrationSchema);
export const Allowance = model('Allowance', allowanceSchema);
export const Plan = model('Plan', planSchema);
export const Coupon = model('Coupon', couponSchema);
export const Payment = model('Payment', paymentSchema);
export const AuditLog = model('AuditLog', auditSchema);
