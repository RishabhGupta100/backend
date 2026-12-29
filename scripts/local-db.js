// Runs a real MongoDB on this computer for development, with data kept in .local-db.
// The first run downloads the MongoDB server from mongodb.com. Use MongoDB Atlas in production.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server-core';

const dbPath = fileURLToPath(new URL('../.local-db', import.meta.url));
mkdirSync(dbPath, { recursive: true });
const server = await MongoMemoryServer.create({
  instance: { port: 27027, ip: '127.0.0.1', dbPath, storageEngine: 'wiredTiger', launchTimeout: 60_000 },
});
console.log(`Local MongoDB is running at ${server.getUri()} (Ctrl+C to stop)`);
const stop = async () => {
  await server.stop({ doCleanup: false });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
