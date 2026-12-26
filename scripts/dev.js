// Runs the API for local work and restarts it when code changes. Without MONGODB_URI it also runs a
// local database, which keeps its data in .data and stays up across restarts.
import { spawn } from 'node:child_process'

if (process.env.NODE_ENV === 'production') throw new Error('Use `npm start` in production.')
if (!process.env.MONGODB_URI) {
  const { localDb } = await import('./local-db.js')
  process.env.MONGODB_URI = await localDb()
  console.log('Local database is running (.data).')
}
const api = spawn(process.execPath, ['--watch-path=src', 'src/index.js'], { stdio: 'inherit', cwd: new URL('..', import.meta.url) })
api.on('exit', (code) => process.exit(code ?? 0))
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => api.kill())
