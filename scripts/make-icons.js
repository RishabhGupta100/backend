// Redraws the PNG icons, icon.svg fallback and link preview from frontend/public/app logo.png:  node scripts/make-icons.js
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const file = (name) => fileURLToPath(new URL(`../../frontend/public/${name}`, import.meta.url));
const source = file('app logo.png');
const white = { r: 255, g: 255, b: 255, alpha: 1 };

const pngOpts = { palette: true, quality: 72, compressionLevel: 9, effort: 10 };

async function makeSquareIcon(size, padRatio = 0.08) {
  const pad = Math.round(size * padRatio);
  const inner = size - pad * 2;
  const trimmed = await sharp(source)
    .trim({ background: '#ffffff', threshold: 12 })
    .resize(inner, inner, { fit: 'contain', background: white })
    .png()
    .toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: white } })
    .composite([{ input: trimmed, left: pad, top: pad }])
    .png(pngOpts)
    .toBuffer();
}

for (const size of [180, 192, 512]) {
  const buf = await makeSquareIcon(size);
  writeFileSync(file(`icon-${size}.png`), buf);
}

// Keep icon.svg lightweight and in sync with the new logo for any cached/direct /icon.svg request.
const svgIconBuf = await makeSquareIcon(96, 0.06);
writeFileSync(
  file('icon.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="22" fill="#fff"/><image href="data:image/png;base64,${svgIconBuf.toString('base64')}" x="4" y="4" width="88" height="88"/></svg>`,
);

// Build rounded badge logo for the OG link preview card.
const ogBadgeInner = await sharp(source)
  .trim({ background: '#ffffff', threshold: 12 })
  .resize(56, 56, { fit: 'contain', background: white })
  .png()
  .toBuffer();
const ogBadge = await sharp({ create: { width: 68, height: 68, channels: 4, background: white } })
  .composite([
    { input: ogBadgeInner, left: 6, top: 6 },
    { input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="68" height="68"><rect width="68" height="68" rx="16" fill="#000"/></svg>'), blend: 'dest-in' },
  ])
  .png()
  .toBuffer();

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
<text x="180" y="126" font-size="36" font-weight="700" fill="#15211f">PingPharma</text>
<text x="96" y="250" font-size="66" font-weight="700" letter-spacing="-2" fill="#15211f">Find medicines nearby.</text><text x="96" y="326" font-size="66" font-weight="700" letter-spacing="-2" fill="#15211f">Track expiry dates.</text>
<rect x="96" y="392" width="1008" height="144" rx="30" fill="#dfe6e4"/>${pills}</svg>`),
)
  .composite([{ input: ogBadge, left: 96, top: 76 }])
  .png(pngOpts)
  .toFile(file('og.png'));
