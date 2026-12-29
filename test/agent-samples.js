// Drawn packs for testing the reading agent. They stand in for photos, so real strips can still be harder.
import sharp from 'sharp';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** Draws a pack. lines: [text, x, y, size, options] */
async function pack({ w = 1200, h = 700, bg = '#d6dcdb', ink = '#1d2b3a', lines, foil, emboss, turn = 0, blur = 0, noise = 0, font = 'Arial', quality = 85, glare }) {
  const domes = foil ? Array.from({ length: 10 }, (_, i) => `<rect x="${60 + (i % 5) * 225}" y="${i < 5 ? 60 : 380}" width="150" height="250" rx="75" fill="#000" fill-opacity="0.05" stroke="#000" stroke-opacity="0.1" stroke-width="3"/>`).join('') : '';
  const text = lines.map(([t, x, y, size, o = {}]) => {
    const base = `x="${x}" y="${y}" font-size="${size}" font-family="${o.font ?? font}" font-weight="${o.weight ?? 400}" ${o.rotate ? `transform="rotate(${o.rotate} ${x} ${y})"` : ''}`;
    if (emboss && o.emboss) return `<text ${base.replace(`x="${x}" y="${y}"`, `x="${x + 1.5}" y="${y + 1.5}"`)} fill="#fff">${esc(t)}</text><text ${base.replace(`x="${x}" y="${y}"`, `x="${x - 1}" y="${y - 1}"`)} fill="#8d9896">${esc(t)}</text><text ${base} fill="${bg}">${esc(t)}</text>`;
    return `<text ${base} fill="${o.fill ?? ink}">${esc(t)}</text>`;
  }).join('');
  const shine = glare ? `<defs><linearGradient id="g"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".85"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect x="${glare}" width="260" height="${h}" fill="url(#g)"/>` : '';
  let image = sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${bg}"/>${domes}${text}${shine}</svg>`)).flatten();
  if (turn) image = sharp(await image.png().toBuffer()).rotate(turn, { background: '#6b5a48' });
  if (blur) image = sharp(await image.png().toBuffer()).blur(blur);
  if (noise) {
    const base = await image.png().toBuffer();
    const { width, height } = await sharp(base).metadata();
    const grain = await sharp({ create: { width, height, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: noise } } }).png().toBuffer();
    image = sharp(base).composite([{ input: grain, blend: 'soft-light' }]);
  }
  return image.jpeg({ quality }).toBuffer();
}
const strip = [
  ['Paracetamol Tablets IP 650 mg', 60, 110, 44, { weight: 700 }], ['CROZIN 650', 60, 210, 92, { weight: 800 }],
  ['Each uncoated tablet contains: Paracetamol IP 650 mg', 60, 270, 26],
  ['Mfd. by: Sunrise Pharmaceuticals Ltd., Baddi (H.P.)', 60, 320, 26],
  ['B.No. PT4821', 60, 480, 40, { emboss: 1 }], ['MFG. 03/2026', 60, 540, 40, { emboss: 1 }], ['EXP. 08/2028', 60, 600, 40, { emboss: 1 }], ['M.R.P. Rs. 32.50 FOR 15 TABS', 60, 655, 32, { emboss: 1 }]];
const want = { name: /crozin 650/i, expiry: '2028-08', made: '2026-03', batch: 'PT4821', mrp: 32.5 };
export const samples = [
  { id: 'strip-clear', photo: () => pack({ foil: 1, lines: strip }), want },
  { id: 'strip-tilt', photo: () => pack({ foil: 1, lines: strip, turn: -7, noise: 12 }), want },
  { id: 'strip-sideways', photo: () => pack({ foil: 1, lines: strip, turn: 90 }), want },
  { id: 'strip-upside-down', photo: () => pack({ foil: 1, lines: strip, turn: 180 }), want },
  { id: 'strip-blur', photo: () => pack({ foil: 1, lines: strip, blur: 2.2, noise: 14, quality: 60 }), want },
  { id: 'strip-emboss', photo: () => pack({ foil: 1, lines: strip, emboss: 1 }), want },
  { id: 'strip-glare', photo: () => pack({ foil: 1, lines: strip, glare: 150 }), want },
  { id: 'box-month-name', photo: () => pack({ bg: '#fff', h: 800, lines: [['Rx', 60, 90, 40], ['Amoxyclav 625', 60, 190, 90, { weight: 800, fill: '#b3261e' }], ['Amoxycillin and Potassium Clavulanate Tablets IP', 60, 250, 34], ['Batch No.:', 60, 420, 34], ['AMX22019', 330, 420, 34, { font: 'Courier New', weight: 700 }], ['Mfg. Date:', 60, 475, 34], ['JAN 2026', 330, 475, 34, { font: 'Courier New', weight: 700 }], ['Exp. Date:', 60, 530, 34], ['DEC 2027', 330, 530, 34, { font: 'Courier New', weight: 700 }], ['MRP Rs.:', 60, 585, 34], ['204.50', 330, 585, 34, { font: 'Courier New', weight: 700 }], ['(Incl. of all taxes)', 520, 585, 26], ['Manufactured by: Medilife Laboratories Pvt. Ltd.', 60, 700, 28]] }), want: { name: /amoxyclav 625/i, expiry: '2027-12', made: '2026-01', batch: 'AMX22019', mrp: 204.5 } },
  { id: 'vial-full-date', photo: () => pack({ w: 900, h: 700, bg: '#f3f7ff', lines: [['TETVAC', 50, 120, 90, { weight: 800, fill: '#0b4a8f' }], ['Adsorbed Tetanus Vaccine IP', 50, 175, 34], ['For I.M. use only  0.5 ml', 50, 225, 30], ['Lot: TV-0932', 50, 420, 34], ['Mfg: 15/02/2026', 50, 470, 34], ['Exp: 14/02/2029', 50, 520, 34], ['Store between 2°C and 8°C. Do not freeze.', 50, 620, 26]] }), want: { name: /tetvac/i, expiry: '2029-02-14', made: '2026-02-15', batch: 'TV-0932' } },
  { id: 'syrup-two-digit', photo: () => pack({ bg: '#fff8ea', h: 760, lines: [['KoffSoft Syrup', 60, 150, 84, { weight: 800, fill: '#7a3b00' }], ['Dextromethorphan Hydrobromide Syrup 100 ml', 60, 210, 32], ['BATCH KS118B', 60, 450, 36], ['MFD 11/25', 60, 505, 36], ['EXP 10/27', 60, 560, 36], ['MRP ₹118.00 incl. of all taxes', 60, 615, 36], ['Mkt. by Greenleaf Healthcare Limited', 60, 700, 28]] }), want: { name: /koffsoft/i, expiry: '2027-10', made: '2025-11', batch: 'KS118B', mrp: 118 } },
  { id: 'one-line', photo: () => pack({ bg: '#e9ecec', h: 420, lines: [['PANTODAC 40', 60, 130, 84, { weight: 800 }], ['Pantoprazole Gastro-resistant Tablets IP 40 mg', 60, 185, 32], ['B.No. 7K0142   MFG. NOV.25   EXP. OCT.28', 60, 330, 38, { font: 'Courier New', weight: 700 }]] }), want: { name: /pantodac 40/i, expiry: '2028-10', made: '2025-11', batch: '7K0142' } },
  { id: 'best-before', photo: () => pack({ bg: '#fff', h: 560, lines: [['VitaPlus C 500', 60, 130, 84, { weight: 800 }], ['Batch: VC771', 60, 330, 36], ['Mfg. Date: 05/2026', 60, 385, 36], ['Best before 24 months from manufacture', 60, 440, 36]] }), want: { name: /vitaplus ?c ?500/i, made: '2026-05', batch: 'VC771', check: true } },
  { id: 'not-medicine', photo: () => pack({ bg: '#ffe9a8', lines: [['Masala Chips', 60, 200, 110, { weight: 800 }], ['Net weight 52 g', 60, 300, 40]] }), want: { none: true } },
  { id: 'blank', photo: () => pack({ lines: [] }), want: { none: true } },
];
