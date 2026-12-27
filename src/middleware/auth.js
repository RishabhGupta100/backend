import { need } from '../lib/http.js'
import { readToken } from '../lib/tokens.js'
import { User } from '../models/index.js'

export const isAdmin = (u) => u?.role === 'admin' || u?.role === 'superadmin'

/** Reads the account  fresh on every request, so blocking someone or changing a role applies at once. */
export async function loadUser(req, _res, next) {
  req.me = null
  const [type, token] = (req.get('authorization') || '').split(' ')
  const claims = type === 'Bearer' && token ? readToken(token) : null
  if (claims) {
    const u = await User.findById(claims.sub)
    if (u && u.verified && u.status === 'active' && u.tokenVersion === claims.v) req.me = u
  }
  next()
}
export const signedIn = (req, _res, next) => { need(req.me, 401, 'Log in to continue.'); next() }
export const adminOnly = (req, _res, next) => {
  need(req.me, 401, 'Log in to continue.')
  need(isAdmin(req.me), 403, 'Only admins can do this.')
  next()
}
