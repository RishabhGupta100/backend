// Redraws the PNG icons and the link preview from frontend/public/icon.svg:  node scripts/make-icons.js
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const file = (name) => fileURLToPath(new URL(`../../frontend/public/${name}`, import.meta.url));
const icon = readFileSync(file('icon.svg'), 'utf8');
const square = icon.replace('rx="14"', 'rx="0"');
for (const size of [180, 192, 512]) await sharp(Buffer.from(square), { density: 72 * (size / 64) }).resize(size, size).png().toFile(file(`icon-${size}.png`));

const pockets = [1, 0, 3, 0, 2, 0, 4, 1, 0, 2, 0, 1];
const pills = pockets
  .map((count, i) => {
    const x = 122 + i * 81;
    const color = i === 0 ? '#a34a08' : i < 3 ? '#735700' : '#27664a';
    return `<rect x="${x}" y="418" width="64" height="92" rx="32" fill="${count ? '#fff' : '#cbd6d3'}"/>${count ? `<text x="${x + 32}" y="474" text-anchor="middle" font-size="30" font-weight="700" fill="${color}">${count}</text>` : ''}`;
  })
  .join('');
await sharp(
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" font-family="Segoe UI, Arial, sans-serif"><rect width="1200" height="630" fill="#f4f6f5"/>
<svg x="96" y="80" width="56" height="56" viewBox="0 0 64 64">${icon.replace(/<\/?svg[^>]*>/g, '')}</svg><text x="168" y="120" font-size="34" font-weight="700" fill="#15211f">PingPharma</text>
<text x="96" y="250" font-size="66" font-weight="700" letter-spacing="-2" fill="#15211f">Find medicines nearby.</text><text x="96" y="326" font-size="66" font-weight="700" letter-spacing="-2" fill="#15211f">Track expiry dates.</text>
<rect x="96" y="392" width="1008" height="144" rx="30" fill="#dfe6e4"/>${pills}</svg>`),
).png().toFile(file('og.png'));
