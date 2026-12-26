// npm run make-admin -- someone@example.com        makes a super admin
// npm run make-admin -- someone@example.com admin   makes an admin
import mongoose from 'mongoose'
import { User } from '../src/models/index.js'
import { localDb } from './local-db.js'

const [email, role = 'superadmin'] = process.argv.slice(2)
if (!email || !['admin', 'superadmin'].includes(role)) { console.error('Usage: npm run make-admin -- email [admin|superadmin]'); process.exit(1) }
await mongoose.connect(process.env.MONGODB_URI || (await localDb()))
const u = await User.findOneAndUpdate({ email: email.toLowerCase(), verified: true }, { role }, { returnDocument: 'after' })
console.log(u ? `${u.name} is now ${role}.` : 'No verified account with that email. Sign up on the website first.')
await mongoose.disconnect()
process.exit(u ? 0 : 1)
