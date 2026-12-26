import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { config } from '../config.js'

const secret = () => Buffer.from(hkdfSync('sha256', config.jwtSecret, 'lookbuy', 'service-keys', 32))

/** Encrypts a value for the database. `id` ties it to its row, so it can't be copied to another one. */
export function lock(id, value) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', secret(), iv).setAAD(Buffer.from(id))
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64')
}
export function unlock(id, text) {
  const b = Buffer.from(text, 'base64')
  const d = createDecipheriv('aes-256-gcm', secret(), b.subarray(0, 12)).setAAD(Buffer.from(id)).setAuthTag(b.subarray(12, 28))
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'))
}
