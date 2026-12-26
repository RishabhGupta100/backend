import { randomUUID } from 'node:crypto'
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { config, isProd } from '../config.js'
import { Upload } from '../models/index.js'
import { HttpError, need } from './http.js'

const TYPES = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' }
const MB = 1048576
export const LOCAL_DIR = path.resolve(import.meta.dirname, '../../.uploads')
const localPath = (key) => path.join(LOCAL_DIR, ...key.split('/'))

const connect = (r2) => new S3Client({
  region: 'auto',
  endpoint: `https://${r2.account}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: r2.key, secretAccessKey: r2.secret },
  requestChecksumCalculation: 'WHEN_REQUIRED',
})
let made = {}
/** The connection for the current settings. Made again when they change. */
function s3() {
  if (made.r2 !== config.r2) made = { r2: config.r2, client: connect(config.r2) }
  return made.client
}
const isLocal = (row) => row.url.startsWith('/uploads/')

/** Gives the browser a short-lived address to send one file to. Type and size are part of the signature. */
export async function presign(me, { folder, contentType, size }) {
  const ext = TYPES[contentType]
  need(ext, 422, 'Use a JPG, PNG, WebP or AVIF photo, or an MP4, WebM or MOV video.')
  const max = contentType.startsWith('video/') ? 5 : 2
  need(size <= max * MB, 422, `That file is over ${max} MB.`)
  const { hasR2 } = config
  need(hasR2 || !isProd, 503, "Photos can't be uploaded yet. Please try again later.")
  const key = `${folder}/${me._id}/${randomUUID()}.${ext}`
  // Local files use addresses without a host: the website passes them on, so they also work through a tunnel.
  const publicUrl = hasR2 ? `${config.r2.publicUrl}/${key}` : `/uploads/${key}`
  const uploadUrl = hasR2
    ? await getSignedUrl(s3(), new PutObjectCommand({ Bucket: config.r2.bucket, Key: key, ContentType: contentType, ContentLength: size }), {
      expiresIn: 300, signableHeaders: new Set(['host', 'content-type', 'content-length']),
    })
    : `/api/uploads/local/${key}`
  await Upload.create({ key, url: publicUrl, owner: me._id, folder, contentType, size })
  return { uploadUrl, publicUrl }
}

export async function saveLocal(key, contentType, buffer) {
  const u = await Upload.findOne({ key, used: false }).lean()
  need(u && u.contentType === contentType && u.size === buffer.length, 403, 'This upload was not expected.')
  await mkdir(path.dirname(localPath(key)), { recursive: true })
  await writeFile(localPath(key), buffer)
}

async function storedSize(row) {
  const { key } = row
  try {
    if (isLocal(row)) return (await stat(localPath(key))).size
    return (await s3().send(new HeadObjectCommand({ Bucket: config.r2.bucket, Key: key }))).ContentLength
  } catch (e) {
    if (e.code === 'ENOENT' || e.$metadata?.httpStatusCode === 404) return null
    throw e
  }
}
const removeFile = (row) => (isLocal(row) ? rm(localPath(row.key), { force: true }) : s3().send(new DeleteObjectCommand({ Bucket: config.r2.bucket, Key: row.key })))

/** Writes a tiny file, opens it at its public address and deletes it, to prove these settings work. */
export async function testStorage(r2 = config.r2) {
  const client = connect(r2)
  const file = { Bucket: r2.bucket, Key: `checks/${randomUUID()}.txt` }
  const send = (command) => client.send(command, { abortSignal: AbortSignal.timeout(10000) })
  try {
    await send(new PutObjectCommand({ ...file, Body: 'ok', ContentType: 'text/plain' }))
    const seen = await fetch(`${r2.publicUrl}/${file.Key}`, { redirect: 'manual', signal: AbortSignal.timeout(10000) }).then((r) => r.ok, () => false)
    await send(new DeleteObjectCommand(file))
    need(seen, 422, 'The keys work, but the test file did not open at the public address. Check that address and that the bucket is public.')
  } catch (e) {
    if (e instanceof HttpError) throw e
    console.error('Storage test failed:', e.name, e.message)
    throw new HttpError(422, 'R2 refused the test file. Check the account ID, both keys, the bucket name and that the token can write to it.')
  } finally { client.destroy() }
}

/**
 * Reserves uploaded files for a listing. `kept` are addresses the listing already has.
 * Everything else must be a finished upload by one of `owners` that no other listing uses.
 */
export async function claim({ photos = [], video = null }, { owners, folder, kept = [] }) {
  const fresh = [...photos, video].filter((u) => u && !kept.includes(u))
  if (!fresh.length) return []
  const rows = await Upload.find({ url: { $in: fresh }, owner: { $in: owners }, folder, used: false }).lean()
  need(rows.length === fresh.length, 422, "One of the files wasn't uploaded properly. Remove it and add it again.")
  need(rows.every((r) => r.contentType.startsWith(r.url === video ? 'video/' : 'image/')), 422, 'Photos must be images and the video must be a video.')
  const sizes = await Promise.all(rows.map((r) => storedSize(r)))
  need(sizes.every((s, i) => s === rows[i].size), 422, "One of the files didn't finish uploading. Remove it and add it again.")
  const got = await Upload.updateMany({ _id: { $in: rows.map((r) => r._id) }, used: false }, { used: true })
  need(got.modifiedCount === rows.length, 409, 'One of the files is already in use. Add it again.')
  return fresh
}

/** Deletes files a listing no longer uses. If storage is down they stay marked unused and the clean-up retries. */
export async function release(urls) {
  if (!urls.length) return
  await Upload.updateMany({ url: { $in: urls } }, { used: false })
  await discard(await Upload.find({ url: { $in: urls } }).lean())
}
async function discard(rows) {
  for (const r of rows) {
    try {
      await removeFile(r)
      await Upload.deleteOne({ _id: r._id })
    } catch (e) { console.error('Could not delete', r.key, e.message) }
  }
}
/** Removes files that were uploaded but never ended up in a listing. */
export const cleanUp = async () => discard(await Upload.find({ used: false, createdAt: { $lt: new Date(Date.now() - 864e5) } }).limit(200).lean())
