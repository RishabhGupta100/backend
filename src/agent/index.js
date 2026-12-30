// MedShelf's rule evaluator. OCR itself now runs in the user's browser (frontend/src/agent),
// so the server needs zero ONNX runtime or model RAM.
import { findName, namesMatch, parsePack } from './parse.js';

export const AGENT = 'medshelf-agent';
const DATE_AREA = /exp|mf[gd]|manufactur|pkd|use\s*by|batch|b\.?\s*no|\d{1,2}[/.-](?:20)?\d{2}(?!\d)/i;

/** The part of the photo that holds these lines, with some room around it. */
function around(lines, room) {
  if (!lines.length) return null;
  const edge = (side, pick) => pick(...lines.map((line) => line.box[side]));
  return {
    left: Math.max(0, edge('left', Math.min) - room), right: Math.min(1, edge('right', Math.max) + room),
    top: Math.max(0, edge('top', Math.min) - room), bottom: Math.min(1, edge('bottom', Math.max) + room),
  };
}

/** Looks at one photo: the whole of it, then closer at the text, then at the dates if those two disagree. */
async function look(photo, read) {
  const first = await read(photo, {});
  const words = first.filter((line) => line.score > 0.7 && line.text.length > 2);
  if (!words.length) return [first];
  const looks = [first, await read(photo, { area: around(words, 0.03), enhance: true })];
  const [a, b] = looks.map((lines) => parsePack([{ photo: 0, lines }]).fields);
  if (a.expiryDate !== b.expiryDate || a.manufactureDate !== b.manufactureDate) {
    const area = around(words.filter((line) => DATE_AREA.test(line.text)), 0.05);
    if (area) looks.push(await read(photo, { area }));
  }
  return looks;
}

/** Evaluates multi-look OCR lines into medicine fields + confidence flags. */
export function evaluateSeen(seen) {
  const pages = seen.flatMap((looks, photo) => looks.map((lines) => ({ photo, lines })));
  const result = parsePack(pages);
  const { fields } = result;

  // Two looks must show the same expiry date, and no look a different one.
  const dates = (seen[fields.expiryPhoto] ?? []).map((lines) => parsePack([{ photo: 0, lines }]).fields.expiryDate).filter(Boolean);
  const datesAgree = dates.length >= 2 && dates.every((date) => date === fields.expiryDate);
  if (fields.expiryDate && !datesAgree) fields.reasons = [...new Set([...fields.reasons, 'The printed expiry date is hard to read.'])];
  fields.needsCheck = fields.reasons.length > 0;

  // The name must be clear and the same in both looks at the photo it came from.
  const nameSure = seen.some((looks) => {
    const names = looks.slice(0, 2).map(findName);
    return names.length === 2 && names.every((name) => name?.clear && namesMatch(name.text, fields.name));
  });
  return { ...result, nameClear: nameSure, sure: result.isMedicine && nameSure && !fields.needsCheck };
}

/** Reads photos of one medicine using the provided reader function (used by unit tests and CLI). */
export async function runAgent(photos, read) {
  if (!read) throw new Error('OCR now runs in the browser. Pass a reader function to runAgent().');
  const seen = [];
  for (const photo of photos) seen.push(await look(photo, read));
  return evaluateSeen(seen);
}
