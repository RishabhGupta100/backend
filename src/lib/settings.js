import { config } from '../config.js'
import { Setting } from '../models/index.js'

const list = (o) => Object.entries(o).map(([value, label]) => ({ value, label, active: true }))
const DEFAULTS = {
  announcement: { text: '', on: false },
  support: { email: '', phone: '' },
  signupsOpen: true,
  approval: { products: false, spaces: false }, // true: an admin checks each listing before it goes live
  productCategories: list({ electronics: 'Electronics', coolers: 'Coolers', books: 'Books', furniture: 'Furniture & gadda', vehicles: 'Cycles & vehicles', hostel: 'Hostel essentials', clothing: 'Clothing', other: 'Other' }),
  spaceCategories: list({ podcast: 'Podcast studio', studio: 'Photo studio', rooftop: 'Rooftop', garden: 'Garden', kitchen: 'Kitchen', meeting: 'Meeting room', practice: 'Practice room', pool: 'Pool', event: 'Events', other: 'Other' }),
  amenities: ['Wi-Fi', 'Air conditioning', 'Parking', 'Power backup', 'Washroom', 'Changing room', 'Projector', 'Sound system', 'Lighting kit', 'Natural light', 'Lift access', 'Drinking water'],
}
export async function getSettings() {
  const s = await Setting.findById('site').lean()
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, s?.[k] ?? v]))
}
/** The public copy leaves out a notice that is switched off. */
export async function publicSettings() {
  const s = await getSettings()
  return { ...s, payments: { on: config.hasPay, test: config.payMode === 'test' }, announcement: s.announcement.on && s.announcement.text ? { text: s.announcement.text } : null }
}
export async function saveSettings(changes) {
  await Setting.updateOne({ _id: 'site' }, { $set: changes }, { upsert: true })
  return getSettings()
}
