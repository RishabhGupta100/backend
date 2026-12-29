import dns from 'node:dns';
import mongoose from 'mongoose';
import { app } from './app.js';
import { config } from './config.js';
import { scheduleReminders } from './services/reminders.js';

if (config.mongoUri.startsWith('mongodb+srv://')) dns.setServers(['8.8.8.8', '1.1.1.1']);

await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 8000 }).catch((error) => {
  console.error(`Could not connect to MongoDB. Check MONGODB_URI, or run "npm run db:local".\n${error.message}`);
  process.exit(1);
});
await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

const server = app.listen(config.port, () => console.log(`API ready on http://localhost:${config.port}`));
scheduleReminders();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => mongoose.disconnect().then(() => process.exit(0))));
}
