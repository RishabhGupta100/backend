// Reads photos from this computer and prints what the agent found: npm run agent:try -- photo.jpg [more photos of the same pack]
import { readFile } from 'node:fs/promises';
import { runAgent } from '../src/agent/index.js';
import { preparePhoto } from '../src/services/images.js';

const files = process.argv.slice(2);
if (!files.length) {
  console.log('Use: npm run agent:try -- photo.jpg [another side of the same pack]');
  process.exit(1);
}
const photos = await Promise.all(files.map(async (file) => (await preparePhoto(await readFile(file))).forReading));
const started = Date.now();
const { sure, isMedicine, fields: { expiryBox, expiryPhoto, ...fields } } = await runAgent(photos);
console.log({ ...fields, isMedicine });
console.log(`${sure ? 'Sure enough to save by itself.' : 'Would ask a person to check.'} Took ${((Date.now() - started) / 1000).toFixed(1)} s.`);
process.exit(0);
