// Refreshes the vendored pdf.js build and fonts (no CDN at runtime).
// Sources: node_modules/pdfjs-dist (install it with `npm i -D pdfjs-dist@6.5.438`)
// and the website repo's vendored fonts. Run: npm run vendor
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = join(root, '..', 'flash-math-site', 'public');
const out = (p) => join(root, 'src/renderer', p);
const jobs = [
  [join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs'), out('vendor/pdfjs/pdf.min.mjs')],
  [join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'), out('vendor/pdfjs/pdf.worker.min.mjs')],
  [join(root, 'node_modules/pdfjs-dist/LICENSE'), out('vendor/pdfjs/LICENSE')],
  ...['fraunces-latin-full-normal', 'fraunces-latin-full-italic', 'instrument-sans-latin-wght-normal', 'jetbrains-mono-latin-400-normal', 'jetbrains-mono-latin-600-normal'].map(
    (f) => [join(site, 'fonts', `${f}.woff2`), out(`fonts/${f}.woff2`)]
  ),
];
for (const [from, to] of jobs) {
  if (!existsSync(from)) {
    console.warn('skip (not found):', from);
    continue;
  }
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  console.log('vendored', to.replace(root + '/', ''));
}
