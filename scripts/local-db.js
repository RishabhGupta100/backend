import { mkdir } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import './mongo-binary.js'

const PORT = 27027
const URI = `mongodb://127.0.0.1:${PORT}/lookbuy?replicaSet=lookbuy&directConnection=true`
const listening = () => new Promise((ok) => {
  const s = net.connect(PORT, '127.0.0.1', () => { s.destroy(); ok(true) })
  s.on('error', () => ok(false))
})

/** Address of the local database. Starts it if it isn't running; a one-member replica set, because bookings use transactions. */
export async function localDb() {
  if (await listening()) return URI
  const { MongoMemoryReplSet } = await import('mongodb-memory-server-core')
  const dbPath = path.resolve(import.meta.dirname, '../.data')
  await mkdir(dbPath, { recursive: true })
  await MongoMemoryReplSet.create({ replSet: { name: 'lookbuy', count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 60000, port: PORT, dbPath, storageEngine: 'wiredTiger' }] })
  return URI
}
