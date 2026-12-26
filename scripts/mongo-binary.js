// One fixed place for the local MongoDB program. By default it depends on the folder a command is run from,
// which can set off a second 880 MB download. Import this before mongodb-memory-server-core.
import path from 'node:path'

process.env.MONGOMS_DOWNLOAD_DIR ??= path.resolve(import.meta.dirname, '../node_modules/.cache/mongodb-memory-server')
