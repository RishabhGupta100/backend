import { Booking, Review, Space } from '../models/index.js'
import { notify } from './live.js'
import { addDays, nowIn } from './time.js'
import { isOver } from './views.js'

/** Works the average out again from the reviews themselves, so it can't drift. */
export async function rate(space) {
  const [x] = await Review.aggregate([{ $match: { space } }, { $group: { _id: null, avg: { $avg: '$stars' }, n: { $sum: 1 } } }])
  await Space.updateOne({ _id: space }, { rating: x ? Math.round(x.avg * 10) / 10 : 0, reviewCount: x?.n ?? 0 }, { timestamps: false })
}

/** Asks each guest once, soon after their booking has ended. */
export async function askForReviews() {
  const now = nowIn()
  const rows = await Booking.find({ status: 'confirmed', reviewed: false, askedReview: { $ne: true }, lastDate: { $gte: addDays(now.date, -7), $lte: now.date } }).limit(200).lean()
  for (const b of rows.filter((x) => isOver(x, now))) {
    const mine = await Booking.updateOne({ _id: b._id, askedReview: { $ne: true } }, { askedReview: true }, { timestamps: false })
    if (mine.modifiedCount) await notify(b.guest, 'spaces', `How was "${b.spaceTitle}"? Give it a rating.`, '/account/bookings')
  }
}
