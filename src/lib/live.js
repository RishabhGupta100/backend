import { config } from '../config.js'
import { Notification, User } from '../models/index.js'
import { send } from './mail.js'

const streams = new Map() // user id -> open connections
const MAX_TABS = 6

export const isOnline = (user) => streams.has(String(user))

/** Tells a person's open pages that something changed. They fetch the details themselves. */
export function push(user, event) {
  for (const s of streams.get(String(user)) ?? []) s.res.write(`data: ${JSON.stringify(event)}\n\n`)
}
export function closeStreams(user) {
  for (const s of [...(streams.get(String(user)) ?? [])]) s.close()
}

/** A long-lived reply that carries push() events. The page reconnects by itself if it drops. */
export function openStream(req, res) {
  const id = String(req.me._id)
  const version = req.me.tokenVersion
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  res.write('data: {"type":"hello"}\n\n')
  const mine = streams.get(id) ?? new Set()
  streams.set(id, mine)
  const beat = setInterval(async () => {
    // Ends the stream if the account was blocked or signed out everywhere since it opened.
    const ok = await User.exists({ _id: id, status: 'active', tokenVersion: version }).catch(() => true)
    if (ok) res.write(': still here\n\n')
    else s.close()
  }, 25e3)
  const s = {
    res,
    close() {
      clearInterval(beat)
      mine.delete(s)
      if (!mine.size && streams.get(id) === mine) streams.delete(id)
      res.end()
    },
  }
  mine.add(s)
  if (mine.size > MAX_TABS) [...mine][0].close()
  req.on('close', () => s.close())
}

/** Email is a courtesy copy: it never blocks or fails the request that caused it. */
export function emailUser(user, subject, line, link, always = false) {
  if (!config.brevoKey) return
  User.findOne({ _id: user, status: 'active', verified: true, ...(!always && { emails: true }) }, 'email').lean()
    .then((u) => u && send(u.email, subject, `${line}\n\nOpen it: ${config.clientUrls[0]}${link}${always ? '' : '\n\nYou can turn these emails off in your LookBuy profile.'}`))
    .catch((e) => console.error('Email not sent:', e.message))
}

/** `always` is for money: that email is sent even to people who turned the others off. */
export async function notify(user, section, text, link, { always } = {}) {
  await Notification.create({ user, section, text, link })
  push(user, { type: 'notification' })
  emailUser(user, text, text, link, always)
}
