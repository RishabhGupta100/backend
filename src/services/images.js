import sharp from 'sharp';
import { Image } from '../models/index.js';
import { badRequest } from '../lib/errors.js';

sharp.concurrency(1);
sharp.cache(false);

/** Checks the upload really is an image, then makes a small copy to keep and, when Gemini will read it, a sharp one. */
export async function preparePhoto(buffer, { forReading: wanted = true } = {}) {
  try {
    const upright = sharp(buffer, { limitInputPixels: 50_000_000 }).rotate();
    const [forReading, forStorage] = await Promise.all([
      wanted ? upright.clone().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer() : null,
      upright.clone().resize(1000, 1000, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toBuffer(),
    ]);
    return { forReading, forStorage };
  } catch {
    throw badRequest('That photo could not be opened. Use a JPG, PNG or WebP image.');
  }
}

export async function attachImages(user, ids) {
  if (!ids.length) return [];
  const owned = await Image.find({ _id: { $in: ids }, user }).distinct('_id');
  await Image.updateMany({ _id: { $in: owned } }, { $set: { attached: true } });
  const found = new Set(owned.map(String));
  return ids.filter((id) => found.has(String(id)));
}
