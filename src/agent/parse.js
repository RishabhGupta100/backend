// Turns lines of text from a pack into medicine details. No AI here: only rules that can be read and tested.
import { resolvePrintedDate } from '../lib/dates.js';
import { joinRows, nextTo, sameRow, under } from './layout.js';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const pad = (value) => String(value).padStart(2, '0');
const D = '[0-9OoQIl|SB]';
const SEP = '\\s*[./\\-\\s]\\s*';
const MONTH = `(${MONTHS.join('|')})[A-Z]*`;
const END = '(?![0-9])';
const PATTERNS = [
  [new RegExp(`^(2[0OoQ]${D}{2})[-/.](${D}{2})(?:[-/.](${D}{2}))?${END}`, 'i'), (m) => [m[3], m[2], m[1]]],
  [new RegExp(`^(${D}{1,2})${SEP}(${D}{1,2})${SEP}(2[0OoQ]${D}{2}|${D}{2})${END}`, 'i'), (m) => [m[1], m[2], m[3]]],
  [new RegExp(`^(${D}{1,2})\\s*[./\\-]?\\s*${MONTH}\\s*[./\\-,']*\\s*(2[0OoQ]${D}{2}|${D}{2})${END}`, 'i'), (m) => [m[1], m[2], m[3]]],
  [new RegExp(`^${MONTH}\\s*[./\\-,']*\\s*(2[0OoQ]${D}{2}|${D}{2})${END}`, 'i'), (m) => [null, m[1], m[2]]],
  [new RegExp(`^(${D}{1,2})${SEP}(2[0OoQ]${D}{2}|${D}{2})${END}`, 'i'), (m) => [null, m[1], m[2]]],
];
const digits = (text) => text.replace(/[OoQ]/g, '0').replace(/[Il|]/g, '1').replace(/S/gi, '5').replace(/B/gi, '8');

/** Reads one date at the start of a text. `fixed` is true when a letter had to be taken as a digit. */
export function readDate(text) {
  for (const [pattern, order] of PATTERNS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const [day, month, year] = order(match);
    const named = MONTHS.indexOf(month.slice(0, 3).toUpperCase());
    const m = named >= 0 ? named + 1 : Number(digits(month));
    const y = Number(digits(year));
    const value = `${y < 100 ? 2000 + y : y}-${pad(m)}${day ? `-${pad(digits(day))}` : ''}`;
    if (!resolvePrintedDate(value, 'end') || value < '2010' || value > '2060') continue;
    const numbers = [day, named >= 0 ? null : month, year].filter(Boolean).join('');
    return { value, length: match[0].length, fixed: /\D/.test(numbers) };
  }
  return null;
}

const DATE_WORD = '(?:\\s*(?:date|dt|on|before))?';
const LABELS = {
  expiry: new RegExp(`(?<![A-Z])(?:exp(?!ec|er|os(?!\\d)|or|an|re|la|el)(?:iry|ires|\\.?)?${DATE_WORD}|use\\s*(?:before|by)(?:\\s*(?:date|dt))?)[\\s.:;,\\-]*`, 'gi'),
  made: new RegExp(`(?<![A-Z])(?:mf[gd]|manufactur(?:ed|ing)|mfg\\.?\\s*d|pkd)\\.?${DATE_WORD}[\\s.:;,\\-]*`, 'gi'),
};
const BATCH_LABEL = '(?<![A-Z])(?:b\\.?\\s*n[oc0]?(?![A-Z])|batch(?:\\s*n[oc0])?|lot(?:\\s*n[oc0])?)[\\s.:;,\\-]*';
const BATCH = new RegExp(`${BATCH_LABEL}((?=[A-Z\\-/]*\\d)[A-Z0-9][A-Z0-9\\-/]{2,19})`, 'i');
const BATCH_ALONE = new RegExp(`${BATCH_LABEL}$`, 'i');
const CODE = /^(?=[A-Z\-/]*\d)[A-Z0-9][A-Z0-9\-/]{2,19}(?![A-Z0-9/%])/i;
const PRICE = '(\\d{1,6}(?:\\.\\d{1,2})?)(?![\\d/\\-])';
const MRP = new RegExp(`(?:m\\.?\\s*r\\.?\\s*p|(?<![A-Z])r\\.p)\\.?[^0-9]{0,14}?${PRICE}`, 'i');
const MRP_ALONE = /m\.?\s*r\.?\s*[pe]\.?[^0-9]{0,8}$/i;
const COUNTS = ['one', 'two', 'three', 'four', 'five'];
const COUNT = `(\\d{1,2}|${COUNTS.join('|')})\\s*(?:\\([^)]{0,15}\\)\\s*)?(month|year|yr)s?`;
const MADE_WORD = '(?:mf[gd]|manufact|pack(?:ing|ag|ed)|pkd)';
/** "Best before 24 months", or "24 months from the date of manufacture" without those words. */
const SHELF_LIVES = [
  new RegExp(`(?:best\\s*(?:use\\s*)?before|use\\s*(?:within|before)|shelf\\s*life|exp(?:iry|ires)?\\.?\\s*(?:date)?)\\D{0,30}?${COUNT}`, 'gi'),
  new RegExp(`(?<![\\d/.])${COUNT}\\W*(?:from|after|of)\\W*(?:the\\s*)?(?:(?:date|month)\\s*of\\s*)?${MADE_WORD}`, 'gi'),
];
/** "Use within 1 month of opening" says nothing about a closed pack. */
const ONCE_OPEN = /open|first\s*use|reconstitut/i;
/** "from MFD" and "manufactured on (MFD)" talk about the date. They are not printed next to it. */
const IN_A_SENTENCE = /(?:from|after|before|of|the)\W*$|\($/i;

const FORMS = [
  ['injection', /injection|\binj\b|i\.?\s?m\.?\s*use|i\.?\s?v\.?\s*use|infusion/i], ['vial', /\bvial|vaccine/i], ['syrup', /syrup|suspension|oral\s*(?:solution|liquid)|linctus/i],
  ['drops', /drops?\b/i], ['cream', /cream|ointment|\bgel\b|lotion/i], ['inhaler', /inhaler|respules?|rotacaps?/i], ['capsule', /capsules?|\bcaps\b/i],
  ['tablet', /tablets?|\btabs?\b/i], ['powder', /powder|sachet/i],
];
const PHARMA = /\b(?:I\.?P|B\.?P|U\.?S\.?P)\b\.?/;
const GENERIC = /^\(|contains|compos|each\s|^tablets?\s*of|vitamin\s*b|\btablets?\b.*\bI\.?P|I\.?P\.?\s*\d|\d\s*(?:mg|mcg|ml|iu)\b.*(?:\+|&)|hydroch|hydrob|sodium|\bHCI\b|domperidone|metformin/i;
const COMPANY_WORDS = /pharma|laborator|limited|\bltd|ltd\b|pvt|healthcare|biotech|\blabs?\b|life\s*science|industries/i;
const NOT_A_NAME = new RegExp(`${COMPANY_WORDS.source}|manufactur|mfg|mfd|mkt|marketed|\\bby\\b|store|storage|keep|protect|warning|schedule|caution|prescription|dosage|direction|directed|lic\\b|licen|batch|\\blot\\b|b\\.?\\s?n[o0]|exp\\b|exp[.:\\d]|expiry|m\\.?r\\.?p|incl|taxes|not\\s|\\buse\\b|before\\s*use|shake|external|indication|best\\s*before|^rx$|net\\s*(?:wt|weight|qty|quantity|content)|www|\\.com|@|website|email|toll|customer|consumer|address|scan|physician|reach\\s*of|registered|trademark|regd|india$|shutterstock|tt?e\\w{0,2}st|^\\W*\\d{6,}\\W*$|(?<!\\d)\\d{3}\\s?\\d{3}(?!\\d)|use\\s*by|dreamstime|istock|alamy|nutri|nutraceutical|excipient|colou?r|excellence|esistan|apsules|citicals|certified|medicines?\\b|supplement|should|swallow|crush|release|^\\W*(?:\\d+\\s*)?(?:tablets?|capsules?|caps?|syrup|drops)\\W*$|eye\\s*drops|eyedrops|temperature|sunlight|moisture`, 'i');
const MEDICINE_WORDS = /tablet|capsule|syrup|suspension|injection|vaccine|ointment|cream|\bdrops?\b|inhaler|\bvial|ampoule|\bmg\b|\d\s*mg|\bmcg\b|\d\s*ml\b|\bI\.?P\b|\bB\.?P\b|\bU\.?S\.?P\b|\bRx\b|schedule\s*h|ayurvedic|eye\s*drops|prescription|dosage|physician|medical practitioner|pharma/i;
const COMPANY = /(?:manufactured|mfd|mfg|mkt|mktd|marketed)\.?\s*(?:&\s*marketed\s*)?(?:in\s*india\s*)?by\s*[:.\-]?\s*(.*[A-Z]{3}.*)/i;

/** Puts back spaces the reader dropped: "PANTODAC40" becomes "PANTODAC 40". */
const spaced = (text) => text.replace(/([A-Za-z]{3,})(\d)/g, '$1 $2').replace(/(\d)(mg|ml|mcg)\b/gi, '$1 $2').replace(/\s+/g, ' ').trim();
/** A slash read as 7 or r: "08708/26" is 08/08/26, "03r2026" is 03/2026. */
const slashes = (text) => text.replace(/(?<!\d)([0-3]\d)7([01]\d\/\d{2})(?!\d)/g, '$1/$2').replace(/(?<!\d)([01]\d)r(20\d{2})(?!\d)/g, '$1/$2');
/** Puts a gap before a label that was read as part of the text in front of it. */
const separated = (text) => slashes(text).replace(/(?<=[A-Z0-9])(?=(?:MFG|MFD|EXP)[.:\s\d]|EXPIRY)/g, ' ').replace(new RegExp(`(?<=\\d)(?=(?:${MONTHS.join('|')})[A-Z]{0,6}[.\\s'/-]*\\d)`, 'g'), ' ');

/** All dates in a text, wherever they are. */
function datesIn(text) {
  const found = [];
  for (let at = 0; at < text.length; at += 1) {
    if (at && /[A-Za-z0-9]/.test(text[at - 1])) continue;
    const date = readDate(text.slice(at));
    if (date) {
      found.push({ ...date, at });
      at += date.length - 1;
    }
  }
  return found;
}

/** "1021" straight after a label: month and year with the gap lost. */
function squeezed(text) {
  const match = /^(0[1-9]|1[0-2])([1-5]\d)(?!\d)/.exec(text);
  return match && { value: `20${match[2]}-${match[1]}`, length: 4, fixed: true };
}

/** Some makers use a date as the batch number: "B.NO. 11/11/26". */
const isBatch = (text, at) => BATCH_ALONE.test(text.slice(0, at));

function findDates(pieces) {
  const found = { expiry: [], made: [] };
  const bare = [];
  const free = [];
  for (const line of joinRows(pieces)) {
    const text = separated(line.text);
    const taken = [];
    for (const kind of ['expiry', 'made']) {
      for (const label of text.matchAll(LABELS[kind])) {
        const at = label.index + label[0].length;
        const rest = text.slice(at);
        // "MFD K11/26": the letter says which factory made it.
        const date = readDate(rest) ?? squeezed(rest) ?? (kind === 'made' && /^[A-Z]\s?\d/.test(rest) ? readDate(rest.slice(1).trimStart()) : null);
        if (date) {
          found[kind].push({ ...date, line, sure: !date.fixed });
          taken.push(at);
        } else if (!/^\s*(?:lic|by|in\b|\d+\s*(?:month|year))/i.test(rest) && !IN_A_SENTENCE.test(text.slice(0, label.index))) bare.push({ kind, at: label.index, line });
      }
    }
    if (/lic/i.test(text)) continue;
    for (const date of datesIn(text)) if (!taken.includes(date.at) && !isBatch(text, date.at)) free.push({ ...date, line });
  }
  // Labels in one column or row, values in another. Same number of both: they belong together in that order.
  const order = (a, b) => a.line.turn - b.line.turn || (sameRow(a.line, b.line) ? a.line.x[0] - b.line.x[0] || a.at - b.at : a.line.y - b.line.y);
  bare.sort(order);
  free.sort(order);
  const values = free.map(({ line }) => line);
  bare.forEach((label, n) => {
    const near = nextTo(label.line, values);
    const inLine = bare.filter(({ line }) => line === label.line);
    const besides = free.filter(({ line }) => line === near);
    const byPlace = besides.length === inLine.length ? besides[inLine.indexOf(label)] : besides.length === 1 && inLine.length === 1 ? besides[0] : null;
    const byOrder = bare.length === free.length ? free[n] : null;
    const date = byOrder ?? byPlace;
    if (date) found[label.kind].push({ ...date, sure: !date.fixed && byPlace === date });
  });
  return found;
}

/** How many months the pack keeps, when it prints that instead of an expiry date: { months, words }. */
export function shelfLife(text) {
  for (const pattern of SHELF_LIVES) {
    for (const match of text.matchAll(pattern)) {
      const after = text.slice(match.index + match[0].length).slice(0, 30);
      if (ONCE_OPEN.test(match[0]) || ONCE_OPEN.test(after) || /open\w*[\s,:]*$/i.test(text.slice(0, match.index))) continue;
      const count = Number(match[1]) || COUNTS.indexOf(match[1].toLowerCase()) + 1;
      const unit = /^m/i.test(match[2]) ? 'month' : 'year';
      const months = count * (unit === 'year' ? 12 : 1);
      if (months >= 1 && months <= 120) return { months, words: `${count} ${unit}${count === 1 ? '' : 's'}` };
    }
  }
  return null;
}

/** "030127" with no label or marks: day, month, year. Only used when a person will check it. */
function sixDigits(text) {
  const match = /^(\d{2})(\d{2})(\d{2})$/.exec(text.trim());
  const date = match && readDate(`${match[1]}/${match[2]}/${match[3]}`);
  return date ? [date] : [];
}

/** The two dates on a pack without labels, or null when there are more or fewer. */
function unlabelled(lines) {
  const usable = lines.filter((line) => !/lic/i.test(line.text));
  for (const find of [(line) => datesIn(separated(line)).filter((date) => !isBatch(separated(line), date.at)), sixDigits]) {
    const dates = usable.flatMap((line) => find(line.text).map((date) => ({ ...date, line, sure: false }))).sort((a, b) => (a.value < b.value ? -1 : 1));
    if (new Set(dates.map((date) => date.value)).size === 2) return { early: dates[0], late: dates.at(-1) };
  }
  return null;
}

/**
 * The expiry date worked out from the manufacturing date. Packs count the month or day of manufacture:
 * made 03/2026 with 24 months of life prints EXP 02/2028, and made 15/02/2026 prints EXP 14/02/2028.
 */
function lastDate(made, months) {
  const [y, m, d] = made.split('-').map(Number);
  if (!d) return new Date(Date.UTC(y, m - 2 + months, 1)).toISOString().slice(0, 7);
  const lastDay = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d - 1, lastDay))).toISOString().slice(0, 10);
}

/** The value seen most often, and whether every reading of it agrees. */
function pick(candidates) {
  if (!candidates.length) return null;
  const votes = new Map();
  for (const { value, sure } of candidates) votes.set(value, (votes.get(value) ?? 0) + (sure ? 2 : 1));
  const [value] = [...votes].sort((a, b) => b[1] - a[1])[0];
  const best = candidates.filter((item) => item.value === value).sort((a, b) => b.sure - a.sure || b.line.score - a.line.score)[0];
  return { ...best, conflict: votes.size > 1 };
}

const plain = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Same word, allowing one misread letter in longer words. */
function alike(a, b) {
  if (a === b) return true;
  if (a.length !== b.length || a.length < 6) return false;
  return [...a].filter((letter, i) => letter !== b[i]).length <= 1;
}

export const namesMatch = (a, b) => alike(plain(a), plain(b));

/** Words of one size that belong together, such as "Amoxyclav" and "625". */
const sameSize = (a, b) => Math.abs(a.height - b.height) < 0.3 * Math.max(a.height, b.height) && !NOT_A_NAME.test(a.text) && !NOT_A_NAME.test(b.text);

export function findName(pieces) {
  const lines = joinRows(pieces, sameSize);
  const generics = new Set(lines.filter(({ text }) => PHARMA.test(text)));
  // "Sodium / Carboxymethyl / Cellulose / Eye Drops IP": the lines above belong to the same generic name.
  for (let grew = true; grew;) {
    grew = false;
    for (const line of lines) {
      const next = !generics.has(line) && under(line, lines);
      if (next && generics.has(next) && line.score > 0.7 && Math.abs(line.height - next.height) < 0.25 * next.height && line.height < 1.25 * next.height) {
        generics.add(line);
        grew = true;
      }
    }
  }
  const usable = lines.filter(({ text, score }) => score > 0.8 && /[A-Za-z]{4}/.test(text) && /[aeiouy]/i.test(text) && text.split(/\s+/).length <= 5 && !NOT_A_NAME.test(text));
  const brands = usable
    .filter((line) => !generics.has(line) && !GENERIC.test(line.text) && !COMPANY_WORDS.test(under(line, lines)?.text ?? ''))
    .map((line) => {
      const times = usable.filter((other) => alike(plain(other.text), plain(line.text))).length;
      // The brand is what is printed big, and what is printed again and again across a strip.
      return { ...line, times, weight: line.height * (1 + 0.6 * Math.min(times - 1, 3)) * line.score };
    })
    .sort((a, b) => b.weight - a.weight);
  const [best] = brands;
  if (best) {
    const mates = [];
    const below = under(best, brands);
    const above = brands.find((line) => under(line, brands) === best);
    if (above && Math.abs(above.height - best.height) < 0.2 * best.height) mates.push(above, best);
    else if (below && Math.abs(below.height - best.height) < 0.2 * best.height) mates.push(best, below);
    else mates.push(best);
    const own = mates.map((line) => plain(line.text));
    const next = brands.find((line) => !own.some((text) => alike(text, plain(line.text))));
    return {
      // A finger over the first letters: "ainEx" here, "PainEx" elsewhere on the pack.
      text: spaced(mates.map(({ text }) => usable.find((line) => line.text.length > text.length && line.text.length <= text.length + 3 && line.text.endsWith(text))?.text ?? text).join(' ')),
      clear: mates.every((line) => line.score > 0.88) && (!next || best.weight > next.weight * 1.2),
      weight: best.weight,
    };
  }
  // A strip repeats its brand along the edge, which helps when that line is hard to read.
  for (const { text } of lines) {
    const words = text.match(/[A-Za-z]{5,}/g) ?? [];
    const repeated = words.find((word, i) => words.indexOf(word) !== i && !NOT_A_NAME.test(word));
    if (repeated) return { text: repeated, clear: false, weight: 0.001 };
  }
  // Generic medicines often print no brand at all, only "Paracetamol Tablets IP 650 mg".
  const generic = lines.filter(({ text, score }) => score > 0.8 && PHARMA.test(text) && /[A-Za-z]{5}/.test(text) && /\d|tablet|capsule/i.test(text) && !/contains|compos|each\s/i.test(text)).sort((a, b) => b.height - a.height)[0];
  return generic ? { text: spaced(generic.text), clear: generic.score > 0.9, weight: 0 } : null;
}

/** The value printed after a label, or beside or below it when the label stands alone. */
function findBatch(lines) {
  for (const line of lines) {
    const inline = BATCH.exec(separated(line.text));
    if (inline && !readDate(inline[1])) return inline[1].toUpperCase();
  }
  const codes = lines.filter((line) => CODE.test(separated(line.text)) && !readDate(separated(line.text)) && !/^\d+(?:\.\d+)?\s*(?:mg|ml|mcg|g)?$/i.test(line.text) );
  const numbers = lines.filter((line) => /^\d{3,12}$/.test(line.text));
  for (const label of lines) {
    if (!BATCH_ALONE.test(label.text)) continue;
    // Values are often printed half a line lower than their labels.
    const lower = () => codes
      .filter((line) => line.turn === label.turn && /[A-Z-]/i.test(line.text) && line.x[0] >= label.x[1] && Math.abs(line.y - label.y) < 1.3 * label.height)
      .sort((a, b) => Math.abs(a.y - label.y) - Math.abs(b.y - label.y) || a.x[0] - b.x[0])[0];
    const value = nextTo(label, [...codes, ...numbers]) ?? lower();
    if (value) return CODE.exec(separated(value.text))[0].toUpperCase();
  }
  return '';
}

function findPrice(lines) {
  for (const line of lines) {
    const inline = MRP.exec(line.text);
    if (inline) return Number(inline[1]) || null;
  }
  const prices = lines.filter((line) => /^\D{0,4}\d{1,5}(?:\.\d{1,2})?$/.test(line.text) && !/[/%]/.test(line.text));
  const label = lines.find((line) => MRP_ALONE.test(line.text));
  if (!label) return null;
  const withPaise = prices.filter((line) => /\.\d{2}$/.test(line.text));
  const value = withPaise.length === 1 ? withPaise[0] : nextTo(label, prices) ?? prices.find((line) => line.turn === label.turn && line.x[0] > label.x[0] && Math.abs(line.y - label.y) < 1.2 * label.height);
  return value ? Number(/[\d.]+$/.exec(value.text)[0]) || null : null;
}

/** Reads the details from the lines of one or more photos: [{ photo, lines }]. */
export function parsePack(pages) {
  const lines = pages.flatMap((page) => page.lines.map((line) => ({ ...line, photo: page.photo })));
  const joined = pages.flatMap((page) => joinRows(page.lines));
  const text = joined.map((line) => line.text).join('\n');
  const dates = { expiry: [], made: [] };
  for (const page of pages) {
    const found = findDates(page.lines.map((line) => ({ ...line, photo: page.photo })));
    dates.expiry.push(...found.expiry);
    dates.made.push(...found.made);
  }
  let made = pick(dates.made);
  let expiry = pick(dates.expiry);
  const reasons = [];

  const life = made && shelfLife(text);
  const workedOut = life && lastDate(made.value, life.months);
  // A doubtful expiry date gives way to the one worked out, unless they are the same.
  if (expiry && workedOut && (expiry.conflict || !expiry.sure || expiry.line.score < 0.88) && expiry.value.slice(0, 7) !== workedOut.slice(0, 7)) expiry = null;
  if (!expiry) {
    // Two dates and no readable label: the later one is almost always the expiry.
    const pairs = pages.map((page) => unlabelled(page.lines.map((line) => ({ ...line, photo: page.photo })))).filter(Boolean);
    if (workedOut) {
      // The picture shown to the person is of the manufacturing date, because that is what must be right.
      expiry = { value: workedOut, line: made.line };
      reasons.push(`The expiry date was worked out: manufacturing date plus "${life.words}" printed on the pack.`);
      if (made.conflict || !made.sure || made.line.score < 0.88) reasons.push('The manufacturing date is hard to read. Check it too.');
    } else if (pairs.length) {
      expiry = pick(pairs.map((pair) => pair.late));
      made ??= pick(pairs.map((pair) => pair.early));
      reasons.push('The word EXP was not found next to this date.');
    }
  } else {
    if (expiry.conflict) reasons.push('The photos show more than one expiry date.');
    if (!expiry.sure || expiry.line.score < 0.88) reasons.push('The printed expiry date is hard to read.');
  }
  if (!expiry) reasons.push('The expiry date could not be read.');
  if (expiry && made && resolvePrintedDate(made.value, 'start').date >= resolvePrintedDate(expiry.value, 'end').date) {
    reasons.push('The expiry date is not after the manufacturing date.');
  }

  const names = pages.map((page) => findName(page.lines)).filter(Boolean);
  // A brand beats a generic name, a clear one beats a doubtful one, and one seen in several looks beats the rest.
  const trust = (name) => (name.weight > 0 ? 4 : 0) + (name.clear ? 2 : 0) + names.filter((other) => namesMatch(other.text, name.text)).length;
  const name = names.sort((a, b) => trust(b) - trust(a))[0];
  const matchLine = (pattern) => lines.map((line) => pattern.exec(separated(line.text))).find(Boolean);
  const company = matchLine(COMPANY)?.[1] ?? '';
  const composition = lines.find((line) => PHARMA.test(line.text) && !NOT_A_NAME.test(line.text))?.text ?? '';
  return {
    isMedicine: MEDICINE_WORDS.test(text),
    fields: {
      name: (name?.text ?? '').slice(0, 120),
      composition: spaced(composition).slice(0, 300),
      form: FORMS.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other',
      manufacturer: (/^.*?\b(?:ltd|limited|llp|inc)\b\.?/i.exec(company)?.[0] ?? company).trim().slice(0, 120),
      batchNo: pages.map((page) => findBatch(joinRows(page.lines)) || findBatch(page.lines)).find(Boolean) ?? '',
      manufactureDate: made?.value ?? '',
      expiryDate: expiry?.value ?? '',
      mrp: pages.map((page) => findPrice(joinRows(page.lines)) ?? findPrice(page.lines)).find(Boolean) ?? null,
      needsCheck: reasons.length > 0,
      reasons,
      expiryPhoto: expiry?.line.photo ?? null,
      expiryBox: expiry?.line.box ?? null,
    },
  };
}
