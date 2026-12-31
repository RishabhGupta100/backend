import dns from 'node:dns';
import mongoose from 'mongoose';
import { app, setLastDbError } from './app.js';
import { config } from './config.js';
import { indexOldMedicines } from './services/discovery.js';
import { scheduleReminders } from './services/reminders.js';

const isAtlas = config.mongoUri.startsWith('mongodb+srv://');
if (isAtlas) {
  try {
    dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4', '1.0.0.1']);
  } catch {
    // Keep system DNS if custom servers are unavailable.
  }
}

const MONGO_OPTIONS = {
  serverSelectionTimeoutMS: 15_000,
  connectTimeoutMS: 15_000,
  socketTimeoutMS: 45_000,
  family: 4,
  maxPoolSize: 10,
};

const MAX_ATTEMPTS = 5;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let shuttingDown = false;

mongoose.connection.on('disconnected', () => {
  if (!shuttingDown) {
    setLastDbError('MongoDB disconnected. Waiting to reconnect.');
    console.warn('[DB] MongoDB disconnected. Waiting to reconnect...');
  }
});
mongoose.connection.on('reconnected', () => {
  setLastDbError(null);
  console.log(`[DB] MongoDB reconnected: ${mongoose.connection.host}/${mongoose.connection.name}`);
});
mongoose.connection.on('error', (error) => {
  setLastDbError(error.message);
  console.error('[DB] MongoDB error:', error.message);
});

const server = app.listen(config.port, () => console.log(`[API] Ready on http://localhost:${config.port}`));
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[API] Port ${config.port} is already in use. Stop the old process and try again.`);
  } else {
    console.error('[API] Server error:', error.message);
  }
  process.exit(1);
});

async function connectMongo() {
  const target = isAtlas ? 'MongoDB Atlas' : 'local MongoDB';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      setLastDbError(`Connecting to ${target} (attempt ${attempt}/${MAX_ATTEMPTS})...`);
      console.log(`[DB] Connecting to ${target}${attempt > 1 ? ` (attempt ${attempt}/${MAX_ATTEMPTS})` : ''}...`);
      await mongoose.connect(config.mongoUri, MONGO_OPTIONS);
      setLastDbError(null);
      console.log(`[DB] MongoDB connected: ${mongoose.connection.host}/${mongoose.connection.name}`);
      return true;
    } catch (error) {
      setLastDbError(error.message);
      await mongoose.disconnect().catch(() => { });
      if (attempt >= MAX_ATTEMPTS) {
        console.error(`[DB] Could not connect to ${target} after ${MAX_ATTEMPTS} attempts: ${error.message}`);
        console.error('[DB] Check MONGODB_URI / internet / Atlas IP whitelist, or run "npm run db:local".');
        return false;
      }
      const waitMs = attempt * 1500;
      console.warn(`[DB] Attempt ${attempt}/${MAX_ATTEMPTS} failed (${error.message}). Retrying in ${waitMs / 1000}s...`);
      await sleep(waitMs);
    }
  }
  return false;
}

if (await connectMongo()) {
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  scheduleReminders();
}
const server = app.listen(config.port, () => console.log(`API ready on http://localhost:${config.port}`));
scheduleReminders();
indexOldMedicines().then((count) => count && console.log(`Made ${count} medicines searchable.`), (error) => console.error('Preparing medicine search failed:', error.message));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(() => {
      mongoose.disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
