import dns from 'node:dns'
import mongoose from 'mongoose'
import { createApp } from './app.js'
import { checkConfig, config, isProd } from './config.js'
import { ensureUniversities } from './lib/universities.js'
import { loadServices } from './lib/services.js'
import { checkPayments } from './lib/pay.js'
import { askForReviews } from './lib/rate.js'
import { cleanUp } from './lib/storage.js'

async function start() {
  checkConfig()
  // Local Windows DNS can fall back to 127.0.0.1 and refuse SRV lookups for mongodb+srv://.
  if (!isProd && config.mongoUri.startsWith('mongodb+srv://')) dns.setServers(['8.8.8.8', '1.1.1.1'])
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10000 })
  await Promise.all(Object.values(mongoose.models).map((m) => m.init())) // unique indexes must exist before traffic
  await Promise.all([ensureUniversities(), loadServices()])
  const server = createApp().listen(config.port, () => {
    console.log(`LookBuy API on ${config.apiUrl}`)
    if (!config.brevoKey) console.log(isProd ? 'Email is off: only the owner can sign up, with a code shown here. Add Brevo in Admin > Settings.' : 'Email is off: codes are shown on screen.')
    if (!config.hasR2) console.log(isProd ? 'R2 is off: photos can\'t be uploaded. Add it in Admin > Settings.' : 'R2 is off: uploads are kept in .uploads.')
  })
  server.on('error', (e) => { console.error(e.message); process.exit(1) })
  const sweep = () => cleanUp().catch((e) => console.error('Clean-up failed:', e.message))
  sweep()
  setInterval(sweep, 6 * 3600e3).unref()

  const check = () => Promise.all([checkPayments(), askForReviews()]).catch((e) => console.error('Regular check failed:', e.message))
  check()
  setInterval(check, 5 * 60e3).unref()

  const stop = () => {
    server.close(async () => { await mongoose.disconnect(); process.exit(0) })
    setTimeout(() => server.closeAllConnections(), 3000).unref() // live streams never end by themselves
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}
start().catch((e) => { console.error(e.message); process.exit(1) })
