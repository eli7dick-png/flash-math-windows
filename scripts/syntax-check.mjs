// Syntax-checks every JS file (node --check), validates JSON/YAML-ish config,
// and makes sure the HTML only references files that exist.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skip = new Set(['node_modules', 'dist', 'vendor', '.git', 'screenshots']);
const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    if (skip.has(f)) continue;
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (['.js', '.mjs', '.cjs'].includes(extname(p))) files.push(p);
  }
})(root);

let failed = 0;
for (const f of files) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    failed++;
    console.error('SYNTAX', f, e.stderr.toString());
  }
}
JSON.parse(readFileSync(join(root, 'config/app.config.json'), 'utf8'));
for (const html of ['src/renderer/index.html', 'src/renderer/print.html']) {
  const src = readFileSync(join(root, html), 'utf8');
  if (/\sstyle=|<style|\son[a-z]+=/i.test(src)) {
    failed++;
    console.error('CSP', html, 'contains inline style or inline event handler');
  }
  for (const m of src.matchAll(/(?:src|href)="([^"#:]+)"/g)) {
    if (!existsSync(join(root, dirname(html), m[1]))) {
      failed++;
      console.error('MISSING', html, m[1]);
    }
  }
}
console.log(`checked ${files.length} files${failed ? `, ${failed} problem(s)` : ', all OK'}`);
process.exit(failed ? 1 : 0);
