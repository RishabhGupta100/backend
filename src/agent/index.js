// PingPharma's rules. The reading itself happens in the user's browser (frontend/src/agent), so the server needs no models.
import { findName, namesMatch, parsePack } from './parse.js';

export const AGENT = 'pingpharma-agent';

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
