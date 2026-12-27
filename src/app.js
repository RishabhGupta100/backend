import compression from 'compression'
import cors from 'cors'
import express, { Router } from 'express'
import helmet from 'helmet'
import mongoose from 'mongoose'
import { config, isProd } from './config.js'
import { HttpError } from './lib/http.js'
import { LOCAL_DIR, presign, saveLocal } from './lib/storage.js'
import { publicSettings } from './lib/settings.js'
import { loadUser, signedIn } from './middleware/auth.js'
import { generalLimit, uploadLimit } from './middleware/limits.js'
import * as v from './middleware/validate.js'
import admin from './routes/admin.js'
import auth from './routes/auth.js'
import bookings from './routes/bookings.js'
import chats from './routes/chats.js'
import listingRoutes from './routes/listings.js'
import me from './routes/me.js'
import payments, { webhook } from './routes/payments.js'
import people from './routes/people.js'
import universities from './routes/universities.js'

export function createApp() {
  const app = express()
  app.set('trust proxy', config.trustProxy)
  app.disable('x-powered-by')
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }))
  app.use(cors({ origin: config.clientUrls, methods: ['GET', 'POST', 'PATCH', 'DELETE', 'PUT'], maxAge: 86400 }))
  app.get('/', (_req, res) => {
    const ok = mongoose.connection.readyState === 1
    res.status(ok ? 200 : 503).json({ ok, service: 'LookBuy API', message: 'LookBuy backend is running.' })
  })
  app.get('/api/health', (_req, res) => {
    const ok = mongoose.connection.readyState === 1
    res.status(ok ? 200 : 503).json({ ok })
  })

  app.post('/api/payments/webhook', express.raw({ type: () => true, limit: '1mb' }), webhook)

  const api = Router()
  if (!isProd) {
    // Local stand-in for R2. Files saved this way keep working after R2 is set up.
    app.use('/uploads', express.static(LOCAL_DIR, { index: false, maxAge: '1h' }))
    api.put('/uploads/local/:folder/:user/:file', express.raw({ type: () => true, limit: '6mb' }), async (req, res) => {
      const { folder, user, file } = req.params
      await saveLocal(`${folder}/${user}/${file}`, req.get('content-type'), req.body)
      res.json({ ok: true })
    })
  }
  api.use(generalLimit, compression(), express.json({ limit: '100kb' }), loadUser)
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  api.use('/auth', auth)
  api.get('/settings', async (_req, res) => res.json(await publicSettings()))
  api.use('/universities', universities)
  api.use('/products', listingRoutes('products'))
  api.use('/spaces', listingRoutes('spaces'))
  api.use('/bookings', bookings)
  api.use('/admin', admin)
  api.post('/uploads/presign', signedIn, uploadLimit, v.body(v.presign), async (req, res) => res.json(await presign(req.me, req.body)))
  api.use('/me', me)
  api.use('/chats', chats)
  api.use('/people', people)
  api.use('/payments', payments)
  app.use('/api', api)

  app.use(() => { throw new HttpError(404, 'Not found') })
  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err)
    if (err instanceof HttpError) return res.status(err.status).json({ message: err.message })
    if (err.type === 'entity.too.large') return res.status(413).json({ message: 'That is too large to send.' })
    if (err.type?.startsWith('entity.') || err instanceof URIError) return res.status(400).json({ message: "We couldn't read that request." })
    console.error(err)
    res.status(500).json({ message: 'Something went wrong on our side. Try again in a minute.' })
  })
  return app
}
