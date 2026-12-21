// Generates every Windows / Microsoft Store image from assets/logo.svg and
// assets/logo-mark.svg:   npm run icons
//
//   build/icon.ico, build/icon.png          exe / installer icon (NSIS)
//   build/appx/*.scale-{100,125,150,200,400}.png and Square44x44Logo.targetsize-*
//                                           MSIX tiles; electron-builder runs makepri on them
//
// Only scale-/targetsize-qualified names are written (no unqualified duplicates),
// otherwise makepri reports conflicting resource candidates.
import sharp from 'sharp';
import { mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const full = readFileSync(join(root, 'assets/logo.svg'));
const mark = readFileSync(join(root, 'assets/logo-mark.svg'));
const NAVY = '#12203a';
const appxDir = join(root, 'build/appx');
mkdirSync(appxDir, { recursive: true });
for (const f of readdirSync(appxDir)) if (f.endsWith('.png')) rmSync(join(appxDir, f));

const SCALES = [100, 125, 150, 200, 400];

/** Square logo (rounded navy tile) of size px, optionally padded, transparent background. */
async function squareFull(px, padFrac = 0) {
  const inner = Math.max(1, Math.round(px * (1 - padFrac * 2)));
  const img = await sharp(full, { density: Math.max(72, (inner / 40) * 72 * 2) }).resize(inner, inner).png().toBuffer();
  return sharp({ create: { width: px, height: px, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: img, gravity: 'center' }])
    .png()
    .toBuffer();
}

/** Plated tile: navy background with the mark centred at markFrac of the shorter side. */
async function plated(w, h, markFrac) {
  const m = Math.round(Math.min(w, h) * markFrac);
  const img = await sharp(mark, { density: Math.max(72, (m / 28) * 72 * 2) }).resize(m, m, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  return sharp({ create: { width: w, height: h, channels: 4, background: NAVY } }).composite([{ input: img, gravity: 'center' }]).png().toBuffer();
}

const out = [];
async function write(name, buf) {
  writeFileSync(join(appxDir, name), buf);
  out.push(name);
}

// name, base width, base height, kind
const TILES = [
  ['StoreLogo', 50, 50, 'full'],
  ['Square44x44Logo', 44, 44, 'full'],
  ['Square150x150Logo', 150, 150, 'plated', 0.5],
  ['Wide310x150Logo', 310, 150, 'plated', 0.56],
  ['SmallTile', 71, 71, 'plated', 0.56], // Square71x71Logo
  ['LargeTile', 310, 310, 'plated', 0.46], // Square310x310Logo
  ['SplashScreen', 620, 300, 'plated', 0.4],
];

for (const [name, bw, bh, kind, frac] of TILES) {
  for (const s of SCALES) {
    const w = Math.round((bw * s) / 100);
    const h = Math.round((bh * s) / 100);
    const buf = kind === 'full' ? await squareFull(w, name === 'StoreLogo' ? 0 : 0.04) : await plated(w, h, frac);
    await write(`${name}.scale-${s}.png`, buf);
  }
}
// Taskbar / Start list / file explorer sizes for the app icon.
for (const t of [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256]) {
  const buf = await squareFull(t, 0);
  await write(`Square44x44Logo.targetsize-${t}.png`, buf);
  await write(`Square44x44Logo.targetsize-${t}_altform-unplated.png`, buf);
  await write(`Square44x44Logo.targetsize-${t}_altform-lightunplated.png`, buf);
}

// ---- build/icon.png + build/icon.ico (PNG-compressed ICO entries) ----
writeFileSync(join(root, 'build/icon.png'), await squareFull(512, 0));
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = await Promise.all(icoSizes.map((s) => squareFull(s, 0)));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icoSizes.length, 4);
const dir = Buffer.alloc(16 * icoSizes.length);
let offset = 6 + dir.length;
icoSizes.forEach((s, i) => {
  const e = i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, e);
  dir.writeUInt8(s >= 256 ? 0 : s, e + 1);
  dir.writeUInt8(0, e + 2);
  dir.writeUInt8(0, e + 3);
  dir.writeUInt16LE(1, e + 4);
  dir.writeUInt16LE(32, e + 6);
  dir.writeUInt32LE(pngs[i].length, e + 8);
  dir.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
writeFileSync(join(root, 'build/icon.ico'), Buffer.concat([header, dir, ...pngs]));

// Also give the renderer a PNG (not used by Windows; handy for docs).
console.log(`wrote ${out.length} appx assets, build/icon.png, build/icon.ico`);
