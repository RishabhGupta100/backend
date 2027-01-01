import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { addDays, daysBetween, resolvePrintedDate, todayIn } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { limit, objectId, parse } from '../middleware/index.js';
import { Image, Medicine, Notification, Scan, User } from '../models/index.js';
import { AGENT, evaluateSeen } from '../agent/index.js';
import { attachImages, preparePhoto } from '../services/images.js';
import { assertRoom, withRoom } from '../services/access.js';
import { createDueNotifications } from '../services/reminders.js';
import { FORMS, loadVision, readMedicine } from '../services/vision.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 3 } });
const perUser = { keyGenerator: (req) => String(req.user._id) };

// ---- Scans -------------------------------------------------------------------------------------

export const scanRoutes = Router();

/** Takes one scan from this month's allowance in a single step, so parallel uploads cannot exceed it. */
async function takeScan(user, monthlyLimit) {
  const month = todayIn(user.timezone).slice(0, 7);
  await User.updateOne({ _id: user._id, 'scanUsage.month': { $ne: month } }, { $set: { scanUsage: { month, count: 0 } } });
  const taken = await User.updateOne(
    { _id: user._id, 'scanUsage.month': month, 'scanUsage.count': { $lt: monthlyLimit } },
    { $inc: { 'scanUsage.count': 1 } },
  );
  return taken.modifiedCount === 1;
}

const ocrLineSchema = z.object({
  text: z.string().max(400),
  score: z.number().min(0).max(1),
  turn: z.number().refine((v) => [0, 90, 180, 270].includes(v)),
  height: z.number().min(0).max(10),
  x: z.tuple([z.number(), z.number()]),
  y: z.number(),
  box: z.object({ left: z.number(), right: z.number(), top: z.number(), bottom: z.number() }),
});
const agentLinesSchema = z.array(z.array(z.array(ocrLineSchema).max(300)).max(4)).max(3);

scanRoutes.post('/', limit(20, 1, perUser), upload.array('photos', 3), async (req, res) => {
  if (!req.files?.length) throw badRequest('Add at least one photo.');
  await assertRoom(req.user); // Before anything is read: an outside reader costs money.
  const vision = await loadVision();
  const photos = await Promise.all(req.files.map((file) => preparePhoto(file.buffer, { forReading: Boolean(vision) })));
  const saved = await Image.insertMany(photos.map((photo) => ({ user: req.user._id, data: photo.forStorage })));
  // The photos are kept whatever happens next, so the user can always fill the form in by hand.
  const answer = (status, message = '', fields = null) => res.json({ images: saved.map((image) => image._id), status, message, fields });

  const usage = { model: AGENT };
  const errors = [];

  // The switch in Admin > Integrations decides who reads: Gemini when it is on, PingPharma's own agent when it is off.
  // The agent runs in the user's browser and sends the text lines it found. The rules are applied here.
  let fields = null;
  let sure = false;
  let nameClear = true;
  let rejected = false;
  if (vision) {
    usage.model = vision.settings.model;
    if (!(await takeScan(req.user, vision.settings.monthlyScanLimit))) {
      return answer('limit', 'You have used this month\'s photo reads. Type the details below.');
    }
    try {
      const answered = await readMedicine(vision, photos.map((photo) => photo.forReading));
      Object.assign(usage, answered.usage);
      rejected = !answered.isMedicine;
      fields = answered.fields;
      sure = Boolean(fields?.name) && !fields.needsCheck;
    } catch (error) {
      console.error('Scan failed:', error.message);
      errors.push(error.message);
      await User.updateOne({ _id: req.user._id, 'scanUsage.count': { $gt: 0 } }, { $inc: { 'scanUsage.count': -1 } });
    }
  } else if (typeof req.body?.agentLines === 'string' && req.body.agentLines.trim()) {
    try {
      const parsed = agentLinesSchema.safeParse(JSON.parse(req.body.agentLines));
      if (!parsed.success) throw new Error('Invalid agent lines payload.');
      const own = evaluateSeen(parsed.data);
      if (own.isMedicine || own.fields.expiryDate) ({ fields, sure, nameClear } = own);
    } catch (error) {
      console.error('Agent evaluation failed:', error.message);
      errors.push(error.message);
    }
  } else if (typeof req.body?.agentError === 'string' && req.body.agentError.trim()) {
    errors.push(req.body.agentError.slice(0, 200));
  }

  const medicine = sure ? await autoSave(req.user, fields, saved.map((image) => image._id)) : null;
  await Scan.create({ user: req.user._id, ok: Boolean(fields) && !rejected, lowConfidence: fields?.needsCheck ?? false, autoSaved: Boolean(medicine?.created), ...usage, error: errors.join(' | ').slice(0, 300) || undefined });
  if (medicine?.created) {
    return res.status(201).json({ images: [], status: 'saved', message: '', fields: null, medicine: present(medicine.created, todayIn(req.user.timezone)) });
  }
  if (medicine?.existing) {
    return answer('ok', `This batch is already on your shelf, with ${medicine.existing.quantity} ${medicine.existing.unit} left. Save it again only if this is new stock.`, fields);
  }
  if (rejected) return answer('not_medicine', 'No medicine was found in this photo. Try again closer to the pack, or type the details below.');
  if (fields) return answer('ok', fields.name && !nameClear ? 'Check the medicine name as well. It was not clear which text on the pack is the name.' : '', fields);
  if (errors.length) return answer('failed', 'The photo could not be read just now. Try again, or type the details below.');
  return answer('not_medicine', 'No medicine details were found in this photo. Try again closer to the pack, or type the details below.');
});

// ---- Images ------------------------------------------------------------------------------------

export const imageRoutes = Router();
imageRoutes.get('/:id', async (req, res) => {
  const image = await Image.findOne({ _id: parse(objectId, req.params.id), user: req.user._id });
  if (!image) throw notFound('Photo');
  res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=31536000, immutable' }).send(image.data);
});

// ---- Medicines ---------------------------------------------------------------------------------

const shortText = (max) => z.string().trim().max(max, `Use ${max} characters or fewer.`).default('');
const medicineSchema = z.object({
  name: z.string({ error: 'Enter the medicine name.' }).trim().min(1, 'Enter the medicine name.').max(120),
  composition: shortText(300),
  form: z.enum(FORMS).default('other'),
  manufacturer: shortText(120),
  batchNo: shortText(40),
  manufactureDate: z.string().default(''),
  expiryDate: z.string({ error: 'Enter the expiry date.' }).min(1, 'Enter the expiry date.'),
  quantity: z.number({ error: 'Enter the quantity.' }).min(0, 'Quantity cannot be negative.').max(1_000_000),
  unit: z.string().trim().min(1).max(20).default('strips'),
  mrp: z.number().min(0).max(10_000_000).nullable().default(null),
  supplier: shortText(120),
  location: shortText(80),
  notes: shortText(500),
  reminderDays: z.number().int().min(1).max(365).nullable().default(null),
});

function toDocument(body) {
  const expiry = resolvePrintedDate(body.expiryDate, 'end');
  if (!expiry) throw Object.assign(badRequest('Enter a valid expiry date.'), { field: 'expiryDate' });
  const made = resolvePrintedDate(body.manufactureDate, 'start');
  if (body.manufactureDate && !made) throw Object.assign(badRequest('Enter a valid manufacturing date.'), { field: 'manufactureDate' });
  if (made && made.date >= expiry.date) {
    throw Object.assign(badRequest('The expiry date must be after the manufacturing date.'), { field: 'expiryDate' });
  }
  return {
    ...body,
    expiryDate: expiry.date,
    expiryPrecision: expiry.precision,
    manufactureDate: made?.date ?? null,
    manufacturePrecision: made?.precision ?? 'month',
  };
}

const present = (medicine, today) => {
  const { user, __v, searchTerms, ...rest } = medicine.toObject ? medicine.toObject() : medicine;
  return { ...rest, id: rest._id, daysLeft: daysBetween(today, rest.expiryDate) };
};

async function addMedicine(user, document, imageIds, source) {
  const medicine = await withRoom(user, async () => {
    const images = await attachImages(user._id, imageIds);
    return Medicine.create({ ...document, user: user._id, images, source });
  });
  await createDueNotifications(user, [medicine]);
  return medicine;
}

const UNIT_FOR = { syrup: 'bottles', drops: 'bottles', injection: 'vials', vial: 'vials', cream: 'tubes', inhaler: 'pieces', powder: 'boxes', device: 'pieces' };

/** Saves what the agent read, as one pack. The person sets the real quantity on the next screen. */
async function autoSave(user, { name, composition, form, manufacturer, batchNo, manufactureDate, expiryDate, mrp }, imageIds) {
  const body = medicineSchema.safeParse({ name, composition, form, manufacturer, batchNo, manufactureDate, expiryDate, mrp, quantity: 1, unit: UNIT_FOR[form] ?? 'strips' });
  if (!body.success) return null;
  const document = toDocument(body.data);
  if (document.batchNo) {
    const existing = await Medicine.findOne({ user: user._id, status: 'active', batchNo: document.batchNo, expiryDate: document.expiryDate, name: document.name });
    if (existing) return { existing };
  }
  return { created: await addMedicine(user, document, imageIds, 'agent') };
}

export const medicineRoutes = Router();

const findOwned = async (req) => {
  const medicine = await Medicine.findOne({ _id: parse(objectId, req.params.id), user: req.user._id });
  if (!medicine) throw notFound('Medicine');
  return medicine;
};
const reply = (req, res, medicine, status = 200) => res.status(status).json({ medicine: present(medicine, todayIn(req.user.timezone)) });

medicineRoutes.get('/', async (req, res) => {
  const today = todayIn(req.user.timezone);
  const medicines = await Medicine.find({ user: req.user._id }).sort({ expiryDate: 1, _id: 1 }).limit(2000).lean();
  res.json({ today, medicines: medicines.map((medicine) => present(medicine, today)) });
});

medicineRoutes.post('/', async (req, res) => {
  const { images: ids, source, ...body } = parse(
    medicineSchema.extend({ images: z.array(objectId).max(3).default([]), source: z.enum(['scan', 'manual']).default('manual') }),
    req.body,
  );
  if (body.quantity <= 0) throw Object.assign(badRequest('Enter how many you have.'), { field: 'quantity' });
  reply(req, res, await addMedicine(req.user, toDocument(body), ids, source), 201);
});

medicineRoutes.put('/:id', async (req, res) => {
  const body = parse(medicineSchema, req.body);
  const medicine = await findOwned(req);
  const before = medicine.expiryDate;
  const wasFinished = medicine.status === 'finished';
  medicine.set(toDocument(body));
  medicine.status = medicine.quantity > 0 ? 'active' : 'finished';
  if (medicine.expiryDate !== before) {
    // Reminders about the old date are now wrong.
    medicine.snoozedUntil = null;
  }
  // Putting a finished medicine back takes a place again.
  await (wasFinished && medicine.status === 'active' ? withRoom(req.user, () => medicine.save()) : medicine.save());
  if (medicine.expiryDate !== before) await Notification.deleteMany({ medicine: medicine._id });
  await createDueNotifications(req.user, [medicine]);
  reply(req, res, medicine);
});

medicineRoutes.post('/:id/use', async (req, res) => {
  const { quantity } = parse(z.object({ quantity: z.number().positive('Enter how many were used.') }), req.body);
  const id = parse(objectId, req.params.id);
  // Condition and subtraction happen together, so two people tapping at once cannot go below zero.
  const medicine = await Medicine.findOneAndUpdate(
    { _id: id, user: req.user._id, status: 'active', quantity: { $gte: quantity } },
    [
      { $set: { quantity: { $round: [{ $subtract: ['$quantity', quantity] }, 3] }, updatedAt: '$$NOW' } },
      { $set: { status: { $cond: [{ $lte: ['$quantity', 0] }, 'finished', 'active'] } } },
    ],
    { returnDocument: 'after', updatePipeline: true },
  );
  if (!medicine) {
    await findOwned(req);
    throw badRequest('You do not have that many left.');
  }
  if (medicine.status === 'finished') await markRead(req.user._id, id);
  reply(req, res, medicine);
});

medicineRoutes.post('/:id/finish', async (req, res) => {
  const medicine = await findOwned(req);
  medicine.set({ status: 'finished', quantity: 0 });
  await medicine.save();
  await markRead(req.user._id, medicine._id);
  reply(req, res, medicine);
});

medicineRoutes.post('/:id/snooze', async (req, res) => {
  const { days } = parse(z.object({ days: z.number().int().min(1).max(90) }), req.body);
  const medicine = await findOwned(req);
  const until = addDays(todayIn(req.user.timezone), days);
  if (until > medicine.expiryDate) throw badRequest('That is after the expiry date. Choose a shorter snooze.');
  medicine.snoozedUntil = until;
  await medicine.save();
  await markRead(req.user._id, medicine._id);
  reply(req, res, medicine);
});

medicineRoutes.delete('/:id', async (req, res) => {
  const medicine = await findOwned(req);
  await medicine.deleteOne();
  await Promise.all([
    Notification.deleteMany({ medicine: medicine._id }),
    Image.deleteMany({ _id: { $in: medicine.images }, user: req.user._id }),
  ]);
  res.status(204).end();
});

// ---- Notifications -----------------------------------------------------------------------------

const markRead = (user, medicine) => Notification.updateMany({ user, medicine, readAt: null }, { $set: { readAt: new Date() } });

export const notificationRoutes = Router();

notificationRoutes.get('/', async (req, res) => {
  const user = req.user._id;
  const [notifications, unread] = await Promise.all([
    Notification.find({ user }).sort({ createdAt: -1, _id: -1 }).limit(100).select('medicine medicineName kind expiryDate daysLeft readAt createdAt').lean(),
    Notification.countDocuments({ user, readAt: null }),
  ]);
  res.json({ unread, notifications: notifications.map(({ _id, ...rest }) => ({ id: _id, ...rest })) });
});

notificationRoutes.post('/read', async (req, res) => {
  const { id } = parse(z.object({ id: objectId.optional() }), req.body);
  await Notification.updateMany({ user: req.user._id, readAt: null, ...(id && { _id: id }) }, { $set: { readAt: new Date() } });
  res.status(204).end();
});
