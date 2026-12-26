import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { config } from '../config.js'
import { Otp } from '../models/index.js'
import { HttpError, need } from './http.js'
import { sendCode } from './mail.js'

const LIFE = 5 * 60e3
const RESEND = 30
const MAX_TRIES = 5
const DAY = 864e5
const MAX_SENDS_PER_DAY = 10

// Codes are short, so they are keyed with the server secret: a leaked database alone can't reveal them.
const hash = (email, purpose, code) => createHmac('sha256', config.jwtSecret).update(`${email}|${purpose}|${code}`).digest('hex')

/** True only for a browser on this computer talking to us directly, not through a tunnel such as ngrok. */
const onThisComputer = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  && ['localhost', '127.0.0.1'].includes((req.get('host') || '').replace(/:\d+$/, '')) && !req.get('x-forwarded-host')

/**
 * Makes and emails a code. With `real: false` nothing is sent, but the reply and limits are identical,
 * so nobody can use this to find out which emails have accounts.
 */
export async function issueOtp(req, email, purpose, { real = true, background = false } = {}) {
  // Without email the code is shown on screen. Doing that for strangers would let them into any account.
  const shown = config.otpEcho && onThisComputer(req)
  // The owner has to get in once to set up email, so their code goes to the server log, which only they can read.
  const logged = !config.brevoKey && !shown && !!config.superAdminEmail && email === config.superAdminEmail
  need(config.brevoKey || shown || logged, 503, "Codes can't be emailed yet, so sign-up and password reset don't work right now. Please try again later.")
  const now = new Date()
  const old = await Otp.findOne({ email, purpose }).lean()
  const wait = old ? Math.ceil((old.sentAt.getTime() + RESEND * 1000 - now) / 1000) : 0
  need(wait <= 0, 429, `Wait ${wait} seconds before asking for another code.`)
  const sameDay = old && now - old.windowStart < DAY
  need(!sameDay || old.sends < MAX_SENDS_PER_DAY, 429, 'Too many codes for this email today. Try again tomorrow.')

  const code = String(randomInt(1000000)).padStart(6, '0')
  const windowStart = sameDay ? old.windowStart : now
  const doc = {
    codeHash: hash(email, purpose, code), tries: 0, sentAt: now, expiresAt: new Date(+now + LIFE),
    windowStart, sends: sameDay ? old.sends + 1 : 1, removeAt: new Date(+windowStart + DAY + LIFE),
  }
  try {
    // Matching on the old sentAt means two simultaneous requests can't both send.
    if (old) {
      const r = await Otp.updateOne({ _id: old._id, sentAt: old.sentAt }, doc)
      need(r.matchedCount, 429, `Wait ${RESEND} seconds before asking for another code.`)
    } else await Otp.create({ email, purpose, ...doc })
  } catch (e) {
    if (e.code === 11000) throw new HttpError(429, `Wait ${RESEND} seconds before asking for another code.`)
    throw e
  }
  if (real && logged) console.log(`Owner's LookBuy code (works for 5 minutes): ${code}`)
  else if (real) {
    const sending = sendCode(email, code, purpose)
    if (background) sending.catch(() => {})
    else {
      try { await sending } catch (e) {
        await Otp.updateOne({ email, purpose }, { sentAt: new Date(0) }) // let them retry straight away
        throw e
      }
    }
  }
  return { email, resendIn: RESEND, ...(shown && real && { devCode: code }), ...(logged && { inLog: true }) }
}

export async function checkOtp(email, purpose, code) {
  // Count the try first, in one step, so parallel guesses can't get past the limit.
  const o = await Otp.findOneAndUpdate({ email, purpose, expiresAt: { $gt: new Date() } }, { $inc: { tries: 1 } }, { returnDocument: 'after' }).lean()
  need(o, 400, 'This code has expired. Ask for a new one.')
  need(o.tries <= MAX_TRIES, 429, 'Too many wrong tries. Ask for a new code.')
  const same = timingSafeEqual(Buffer.from(o.codeHash), Buffer.from(hash(email, purpose, code)))
  need(same, 400, "That code doesn't match. Check the email and try again.")
  // Spend the code. Only one request can win this.
  const spent = await Otp.updateOne({ _id: o._id, codeHash: o.codeHash, expiresAt: { $gt: new Date() } }, { expiresAt: new Date(0) })
  need(spent.modifiedCount, 400, 'This code has expired. Ask for a new one.')
}
