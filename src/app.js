import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { config } from './config.js';
import { ApiError } from './lib/errors.js';
import { handleErrors, limit, requireUser, sameOrigin } from './middleware/index.js';
import { accountRoutes } from './routes/account.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { discoverRoutes } from './routes/discover.js';
import { planRoutes } from './routes/plans.js';
import { profileRoutes } from './routes/profile.js';
import { imageRoutes, medicineRoutes, notificationRoutes, scanRoutes } from './routes/medicines.js';
import { storeRoutes } from './routes/store.js';
import { loadVision } from './services/vision.js';

export const app = express();
app.set('trust proxy', config.trustProxy);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
app.use(cors({ origin: config.clientUrls, credentials: true }));
app.use(sameOrigin);
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
app.use('/api', limit(600, 5), (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

let lastDbError = null;
export const setLastDbError = (message) => { lastDbError = message || null; };

const health = () => {
  const ok = mongoose.connection.readyState === 1;
  return {
    ok,
    message: ok ? 'API is running' : `API is running, but database is not connected: ${lastDbError || 'unknown reason'}`,
  };
};

app.get('/', (req, res) => {
  const info = health();
  res.status(info.ok ? 200 : 503).send(info.message);
});
app.get('/api/health', (req, res) => {
  const info = health();
  res.status(info.ok ? 200 : 503).json(info);
});
/** Tells the page whether to read photos on the user's device, or leave it to the outside AI service. Asked before sign-in. */
app.get('/api/reader', async (req, res) => res.json({ onDevice: !(await loadVision()) }));
app.use('/api/auth', authRoutes);
app.use('/api/discover', discoverRoutes);
app.use('/api/account', requireUser, accountRoutes);
app.use('/api/profile', requireUser, profileRoutes);
app.use('/api/plans', requireUser, planRoutes);
app.use('/api/store', requireUser, storeRoutes);
app.use('/api/scans', requireUser, scanRoutes);
app.use('/api/images', requireUser, imageRoutes);
app.use('/api/medicines', requireUser, medicineRoutes);
app.use('/api/notifications', requireUser, notificationRoutes);
app.use('/api/admin', adminRoutes);
app.use((req, res, next) => next(new ApiError(404, 'Not found.')));
app.use(handleErrors);
