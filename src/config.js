import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (process.env.NODE_ENV !== 'test' && existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const missing = ['MONGODB_URI', 'JWT_SECRET', 'ENCRYPTION_KEY'].filter((key) => !env[key]);
if (missing.length) throw new Error(`Missing in .env: ${missing.join(', ')}. Run "npm run setup" first.`);
if (!/^[0-9a-f]{64}$/i.test(env.ENCRYPTION_KEY)) throw new Error('ENCRYPTION_KEY must be 64 hex characters.');
if (env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters.');

const clientUrls = (env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((url) => url.trim().replace(/\/$/, ''))
  .filter(Boolean);

export const config = {
  isProduction: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT) || 5000,
  mongoUri: env.MONGODB_URI,
  clientUrl: clientUrls[0],
  clientUrls,
  trustProxy: Number(env.TRUST_PROXY) || 0,
  jwtSecret: env.JWT_SECRET,
  encryptionKey: Buffer.from(env.ENCRYPTION_KEY, 'hex'),
  reminderHour: Math.min(23, Math.max(0, Number(env.REMINDER_HOUR ?? 9) || 0)),
  geocoderUrl: (env.GEOCODER_URL || 'https://nominatim.openstreetmap.org').replace(/\/$/, ''),
  geocoderAgent: env.GEOCODER_USER_AGENT || 'medicine-store-search/1.0',
  reminderTimezone: env.REMINDER_TIMEZONE || 'Asia/Kolkata',
};
