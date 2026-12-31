// Turns the many ways a medicine is written ("DOLO-650", "Dolo 650mg Tab") into the same words, and forgives spelling.
const FORM_WORDS = {
  cap: 'capsule', caps: 'capsule', capsule: 'capsule', capsules: 'capsule',
  syp: 'syrup', syr: 'syrup', syrup: 'syrup', syrups: 'syrup',
  inj: 'injection', injection: 'injection', injections: 'injection', vial: 'injection', vials: 'injection',
  oint: 'ointment', ointment: 'ointment', cream: 'cream', crm: 'cream', gel: 'gel', lotion: 'lotion',
  susp: 'suspension', suspension: 'suspension', drop: 'drops', drops: 'drops', inhaler: 'inhaler', powder: 'powder', sachet: 'powder',
};
const FORM_FIELD = { capsule: 'capsule', syrup: 'syrup', injection: 'injection', vial: 'injection', cream: 'cream', drops: 'drops', inhaler: 'inhaler', powder: 'powder' };
const UNITS = { mg: '', gm: 'g', gms: 'g', g: 'g', ug: 'mcg', mcg: 'mcg', ml: 'ml', iu: 'iu' };
// Most medicines are tablets and few names say so, so asking for the word would hide good matches.
const NOISE = new Set(['tablet', 'tablets', 'tab', 'tabs', 'strip', 'strips', 'medicine', 'and', 'with', 'of', 'the', 'for', 'ip', 'bp', 'usp']);
const FORMS = new Set(Object.values(FORM_WORDS));
export const isNumber = (word) => /^\d/.test(word);

export function words(text = '') {
  const spaced = text
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/([a-z]{3,})(?=\d)/g, '$1 ')
    .replace(/(\d)(?=(?:mg|mcg|ug|ml|gms?|g|iu)\b|[a-z]{3})/g, '$1 ');
  const found = spaced.match(/\d+(?:\.\d+)?(?![\p{L}\p{N}])|[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return found.map((word) => UNITS[word] ?? FORM_WORDS[word] ?? word).filter((word) => word && !NOISE.has(word));
}

/** The words stored with a medicine and indexed for search. */
export function searchTerms({ name, composition, form }) {
  const own = words(name);
  const joined = own.filter((word) => !FORMS.has(word)).join('');
  return [...new Set([...own, joined, ...words(composition), FORM_FIELD[form]].filter(Boolean))].slice(0, 60);
}

/** Batches with the same key are the same product. */
export function productKey({ name, composition, form }) {
  const own = words(name);
  const label = own.filter((word) => !FORMS.has(word));
  if (!label.some(isNumber)) label.push(...words(composition).filter(isNumber));
  const kind = own.find((word) => FORMS.has(word)) ?? FORM_FIELD[form] ?? '';
  return `${label.join(' ')}|${kind === 'capsule' ? '' : kind}`;
}

/** What a person typed. usable is false when it is too general, such as "500 mg" or "syrup". */
export function readQuery(text) {
  const all = [...new Set(words(text))].slice(0, 8);
  const names = all.filter((word) => !isNumber(word) && !FORMS.has(word) && !Object.values(UNITS).includes(word));
  return { all, usable: names.some((word) => word.length > 1) && all.join('').length >= 3 };
}

/** Higher is closer: the exact name, then names that start with it, then matches inside, then ingredients. */
export function relevance(asked, medicine) {
  const own = words(medicine.name);
  const label = own.join(' ');
  const wanted = asked.join(' ');
  if (label === wanted) return 6;
  if (label.startsWith(`${wanted} `)) return 5;
  if (asked.every((word) => own.includes(word))) return 4;
  if (label.startsWith(wanted)) return 3;
  if (asked.every((word) => own.some((mine) => mine.startsWith(word)))) return 2;
  const contents = words(medicine.composition);
  return asked.every((word) => own.includes(word) || contents.includes(word)) ? 1 : 0;
}

/** The sound of a word: "crosin" and "Crocin", "amoxicillin" and "Amoxycillin" come out the same. */
export function sound(word) {
  const plain = word
    .replace(/ph/g, 'f').replace(/th/g, 't').replace(/ck/g, 'k').replace(/x/g, 'ks')
    .replace(/c(?=[eiy])/g, 's').replace(/[cq]/g, 'k').replace(/z/g, 's').replace(/w/g, 'v').replace(/y/g, 'i')
    .replace(/(.)\1+/g, '$1');
  return plain[0] + plain.slice(1).replace(/[aeiou]/g, '').replace(/(.)\1+/g, '$1');
}

/** Letters to add, drop, change or swap to turn a into b. */
function edits(a, b) {
  let before = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    before = last;
    last = row;
  }
  return last[b.length];
}

/** The known words closest to a misspelt one, or an empty list when nothing is close enough. */
export function closest(typed, known) {
  if (typed.length < 4 || isNumber(typed)) return [];
  const allowed = typed.length < 8 ? 1 : 2;
  const spoken = sound(typed);
  let best = allowed + 0.5;
  let found = [];
  for (const word of known) {
    let distance = Infinity;
    if (word.includes(typed)) distance = 0.4;
    else if (spoken[0] === sound(word)[0]) {
      if (spoken.length > 2 && spoken === sound(word)) distance = 0.5;
      else if (Math.abs(word.length - typed.length) <= allowed) distance = edits(typed, word);
      // Still typing: compare with the start of the word.
      if (word.length > typed.length) {
        const start = word.slice(0, typed.length);
        distance = Math.min(distance, spoken.length > 2 && spoken === sound(start) ? 0.9 : edits(typed, start) + 0.4);
      }
    }
    if (distance < best) [best, found] = [distance, [word]];
    else if (distance === best) found.push(word);
  }
  return found.slice(0, 5);
}
