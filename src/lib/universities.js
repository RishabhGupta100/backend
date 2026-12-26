import { readFile } from 'node:fs/promises'
import { University } from '../models/index.js'

/** Adds the national list. Names and cities an admin has edited, and hidden universities, stay as they are. */
export async function loadUniversities() {
  const list = JSON.parse(await readFile(new URL('../../data/universities.json', import.meta.url), 'utf8'))
  await University.bulkWrite(list.map(({ id, name, city, state, alias }) => ({
    updateOne: { filter: { _id: id }, update: { $set: { state, alias }, $setOnInsert: { name, city, active: true } }, upsert: true },
  })), { ordered: false })
  return list.length
}
/** Runs when the server starts, so a new database is ready without a separate step. */
export async function ensureUniversities() {
  if (await University.exists({ state: { $gt: '' } })) return
  console.log(`Loaded ${await loadUniversities()} universities.`)
}
