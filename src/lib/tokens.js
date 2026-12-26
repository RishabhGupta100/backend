import jwt from 'jsonwebtoken'
import { config } from '../config.js'

const OPTS = { algorithm: 'HS256', issuer: 'lookbuy' }
export const signToken = (u) => jwt.sign({ v: u.tokenVersion }, config.jwtSecret, { ...OPTS, subject: String(u._id), expiresIn: '7d' })
export function readToken(token) {
  try { return jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'], issuer: 'lookbuy' }) } catch { return null }
}
