// Measures the agent on real photos.
// 1. Put photos in ../pack-photos. Use a folder per medicine when it has more than one photo.
// 2. npm run agent:check   writes what the agent read to answers.csv
// 3. Correct answers.csv by looking at the packs, then run it again to see the score.
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent } from '../src/agent/index.js';
import { preparePhoto } from '../src/services/images.js';

const folder = process.argv[2] ?? fileURLToPath(new URL('../../pack-photos', import.meta.url));
const answersFile = join(folder, 'answers.csv');
const COLUMNS = ['photo', 'name', 'expiryDate', 'manufactureDate', 'batchNo', 'mrp'];
const isPhoto = (name) => /\.(jpe?g|png|webp)$/i.test(name);

const toCsv = (rows) => `\uFEFF${rows.map((row) => row.map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n')}\r\n`;
const fromCsv = (text) => text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map((line) => [...line.matchAll(/(?:^|[,;\t])(?:"((?:[^"]|"")*)"|([^,;\t]*))/g)].map((cell) => (cell[1]?.replaceAll('""', '"') ?? cell[2] ?? '').trim()));

/** Excel likes to change 2027-08 into Aug-27 and similar. */
function tidyDate(value) {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const two = (number) => String(number).padStart(2, '0');
  let match = /^([a-z]{3})[a-z]*[-\s/.]?(\d{2}|\d{4})$/i.exec(value);
  if (match && months.includes(match[1].toLowerCase())) return `${match[2].length === 2 ? `20${match[2]}` : match[2]}-${two(months.indexOf(match[1].toLowerCase()) + 1)}`;
  match = /^(\d{1,2})[-/.](\d{4})$/.exec(value);
  if (match) return `${match[2]}-${two(match[1])}`;
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
  return match ? `${match[3]}-${two(match[2])}-${two(match[1])}` : value;
}
const plain = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const same = {
  name: (a, b) => plain(a) === plain(b),
  expiryDate: (a, b) => tidyDate(a) === b,
  manufactureDate: (a, b) => tidyDate(a) === b,
  batchNo: (a, b) => plain(a) === plain(b),
  mrp: (a, b) => (Number(a) || 0) === (Number(b) || 0),
};

await mkdir(folder, { recursive: true });
const packs = [];
for (const entry of await readdir(folder, { withFileTypes: true })) {
  if (entry.isDirectory()) {
    const photos = (await readdir(join(folder, entry.name))).filter(isPhoto).sort().slice(0, 3);
    if (photos.length) packs.push({ id: entry.name, files: photos.map((name) => join(folder, entry.name, name)) });
  } else if (isPhoto(entry.name)) packs.push({ id: entry.name, files: [join(folder, entry.name)] });
}
if (!packs.length) {
  console.log(`Put photos of medicine packs in ${folder}, then run this again.`);
  process.exit(0);
}

const known = new Map((existsSync(answersFile) ? fromCsv(await readFile(answersFile, 'utf8')).slice(1) : []).map((row) => [row[0], row]));
const added = [];
const score = Object.fromEntries(Object.keys(same).map((key) => [key, 0]));
let checked = 0;
let saved = 0;
let savedWrong = 0;
for (const { id, files } of packs) {
  let result;
  try {
    result = await runAgent(await Promise.all(files.map(async (file) => (await preparePhoto(await readFile(file))).forReading)));
  } catch (error) {
    console.log(`${id}: could not be read (${error.message})`);
    continue;
  }
  const { fields, sure } = result;
  const answer = known.get(id);
  if (!answer) {
    added.push([id, ...COLUMNS.slice(1).map((key) => fields[key])]);
    console.log(`${id}: ${fields.name || 'no name'}, expiry ${fields.expiryDate || 'not found'}${sure ? '' : ' (would ask a person)'}`);
    continue;
  }
  checked += 1;
  const wrong = COLUMNS.slice(1).filter((key, i) => {
    const right = same[key](answer[i + 1] ?? '', fields[key] ?? '');
    if (right) score[key] += 1;
    return !right;
  });
  if (sure) saved += 1;
  if (sure && wrong.some((key) => key === 'expiryDate' || key === 'name')) savedWrong += 1;
  console.log(`${id}: ${wrong.length ? wrong.map((key) => `${key} should be "${answer[COLUMNS.indexOf(key)]}", read "${fields[key] ?? ''}"`).join('; ') : 'all correct'}${sure ? '' : ' (would ask a person)'}`);
}
if (added.length) {
  await writeFile(answersFile, toCsv([COLUMNS, ...known.values(), ...added]));
  console.log(`\n${added.length} new pack${added.length === 1 ? '' : 's'} added to ${answersFile}. Correct any wrong values there, then run this again.`);
}
if (checked) {
  console.log(`\nScore on ${checked} checked pack${checked === 1 ? '' : 's'}:`);
  for (const [key, right] of Object.entries(score)) console.log(`  ${key.padEnd(16)} ${right}/${checked}`);
  console.log(`  Saved by itself  ${saved}/${checked}, of which ${savedWrong} had a wrong name or expiry date`);
}
process.exit(0);
