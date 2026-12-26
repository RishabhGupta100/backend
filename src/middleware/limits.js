import { ipKeyGenerator, rateLimit } from 'express-rate-limit'

const make = (minutes, limit, message, key) => rateLimit({
  windowMs: minutes * 60e3, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { message },
  ...(key && { keyGenerator: key }),
})
const SLOW = 'Too many tries. Wait a few minutes and try again.'
const perUser = (req) => (req.me ? `u:${req.me._id}` : ipKeyGenerator(req.ip))

export const generalLimit = make(1, 300, 'Too many requests. Wait a minute and try again.')
// Wide per address, because a whole hostel can share one. The per-account limit does the real work.
export const authLimit = make(15, 200, SLOW)
export const loginLimit = make(15, 10, SLOW, (req) => `${ipKeyGenerator(req.ip)}|${String(req.body?.email ?? '').toLowerCase().trim().slice(0, 200)}`)
export const writeLimit = make(15, 120, SLOW, perUser)
export const messageLimit = make(1, 40, 'You are sending messages very fast. Wait a minute.', perUser)
export const newChatLimit = make(60, 30, 'You started many conversations in a short time. Try again in an hour.', perUser)
export const passwordLimit = make(15, 10, SLOW, perUser)
export const serviceLimit = make(15, 30, SLOW, perUser)
export const uploadLimit = make(60, 60, 'Too many uploads. Try again in an hour.', perUser)
