import bcrypt from 'bcryptjs'
import { User } from '../models/index.js'
import { need } from './http.js'

/** Asks for the password again before something serious, so an unlocked computer isn't enough. */
export async function checkPassword(req, given, message = "That password isn't right.") {
  const { passwordHash } = await User.findById(req.me._id, 'passwordHash').lean()
  need(await bcrypt.compare(given, passwordHash), 403, message)
}
