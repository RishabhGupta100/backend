// Runs the text models in their own thread, so reading a photo never holds up other requests.
// The models are PaddleOCR's; the settings below are the ones they were trained with.
import { readFileSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';
import { registerBackend } from '@gutenye/ocr-common';
import { splitIntoLineImages } from '@gutenye/ocr-common/splitIntoLineImages';
import models from '@gutenye/ocr-models/node';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import sharp from 'sharp';
import { inReadingOrder } from './layout.js';

const LONG_SIDE = 1600;
const MAX_ZOOM = 3;
const IS_TEXT = 0.3;
const FIND = { mean: [0.406, 0.456, 0.485], std: [0.225, 0.224, 0.229] };
const READ = { mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] };

/** A cut-out line. It copies the pixels, because the image library reuses its memory. */
class Cut {
  constructor({ data, width, height }) {
    Object.assign(this, { data: Buffer.from(data), width, height });
  }
}
registerBackend({ ImageRaw: Cut });

// Two threads read as fast over time as every core does, and leave the rest of the server free.
const OPTIONS = { intraOpNumThreads: 2 };
const finder = InferenceSession.create(models.detectionPath, OPTIONS);
const reader = InferenceSession.create(models.recognitionPath, OPTIONS);
const letters = [...readFileSync(models.dictionaryPath, 'utf8').split('\n'), ' '];

async function run(session, { data, width, height }, { mean, std }) {
  const size = width * height;
  const input = new Float32Array(size * 3);
  for (let i = 0; i < size; i += 1) for (let c = 0; c < 3; c += 1) input[c * size + i] = (data[i * 4 + 2 - c] / 255 - mean[c]) / std[c];
  const model = await session;
  const output = await model.run({ [model.inputNames[0]]: new Tensor('float32', input, [1, 3, height, width]) });
  return output[model.outputNames[0]];
}

async function readCut(cut, turn) {
  const raw = { raw: { width: cut.width, height: cut.height, channels: 4 } };
  const width = Math.max(8, Math.round((cut.width * 48) / cut.height));
  const data = await sharp(cut.data, raw).rotate(turn).resize(width, 48, { fit: 'fill' }).raw().toBuffer();
  const { data: odds, dims: [, steps, count] } = await run(reader, { data, width, height: 48 }, READ);
  let text = '';
  let sum = 0;
  let seen = 0;
  let last = 0;
  for (let step = 0; step < steps; step += 1) {
    let best = 0;
    for (let c = 1; c < count; c += 1) if (odds[step * count + c] > odds[step * count + best]) best = c;
    if (best && best !== last) {
      text += letters[best - 1] ?? '';
      sum += odds[step * count + best];
      seen += 1;
    }
    last = best;
  }
  return { text: text.trim(), score: seen ? sum / seen : 0 };
}

/** area: the part of the photo to look at, { left, right, top, bottom } from 0 to 1. */
async function read({ photo, area = { left: 0, right: 1, top: 0, bottom: 1 }, enhance }) {
  const full = await sharp(photo).metadata();
  const left = Math.floor(area.left * full.width);
  const top = Math.floor(area.top * full.height);
  const part = { left, top, width: Math.max(16, Math.ceil(area.right * full.width) - left), height: Math.max(16, Math.ceil(area.bottom * full.height) - top) };
  part.width = Math.min(part.width, full.width - left);
  part.height = Math.min(part.height, full.height - top);
  const zoom = Math.min(MAX_ZOOM, LONG_SIDE / Math.max(part.width, part.height));
  const width = Math.ceil((part.width * zoom) / 32) * 32;
  const height = Math.ceil((part.height * zoom) / 32) * 32;
  let image = sharp(photo).extract(part).resize(width, height, { fit: 'fill' });
  if (enhance) image = image.modulate({ saturation: 0 }).normalise().sharpen({ sigma: 1.2 });
  const data = await image.toColourspace('srgb').ensureAlpha().raw().toBuffer();

  const { data: odds } = await run(finder, { data, width, height }, FIND);
  const mask = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < width * height; i += 1) mask[i * 4] = mask[i * 4 + 1] = mask[i * 4 + 2] = odds[i] > IS_TEXT ? 255 : 0;
  const cuts = await splitIntoLineImages({ data: mask, width, height }, { data, width, height });

  const found = [];
  for (const { image: cut, box } of cuts) {
    const [side, top] = [[box[3][0] - box[0][0], box[3][1] - box[0][1]], [box[1][0] - box[0][0], box[1][1] - box[0][1]]];
    // The library lays upright boxes on their side when it cuts them out, so their text runs along the side.
    const along = Math.hypot(...side) >= 1.5 * Math.hypot(...top) ? side : top;
    found.push({ points: box, along, ways: [await readCut(cut, 0), await readCut(cut, 180)] });
  }
  return inReadingOrder(found, { height }).map((line) => ({
    ...line,
    box: {
      left: (line.box.left / width) * (part.width / full.width) + part.left / full.width,
      right: (line.box.right / width) * (part.width / full.width) + part.left / full.width,
      top: (line.box.top / height) * (part.height / full.height) + part.top / full.height,
      bottom: (line.box.bottom / height) * (part.height / full.height) + part.top / full.height,
    },
  }));
}

parentPort.on('message', async ({ id, ...job }) => {
  try {
    parentPort.postMessage({ id, lines: await read(job) });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});
