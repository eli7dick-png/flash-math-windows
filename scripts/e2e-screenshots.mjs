// Headless UI run against the mock API: sign-in, library, viewer, print dialog
// and a dry-run print. Linux: needs xvfb-run.  npm run screenshots
// Output: screenshots/*.png + screenshots/e2e-results.json
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { makeServer, createState } = require('../test/mock-server.js');
const electron = require('electron');

const state = createState();
const server = makeServer(state);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const outDir = join(root, 'screenshots');

const fakePrinters = [
  { name: 'HP LaserJet Pro M404n', displayName: 'HP LaserJet Pro M404n', description: 'Room 214', isDefault: true, status: 0, options: {} },
  { name: 'Brother HL-L2350DW', displayName: 'Brother HL-L2350DW', description: 'Teachers lounge', isDefault: false, status: 0, options: {} },
  { name: 'Microsoft Print to PDF', displayName: 'Microsoft Print to PDF', options: {} },
  { name: 'Microsoft XPS Document Writer', displayName: 'Microsoft XPS Document Writer', options: {} },
  { name: 'OneNote (Desktop)', displayName: 'OneNote (Desktop)', options: {} },
  { name: 'Fax', displayName: 'Fax', options: {} },
  { name: 'Office Copier', displayName: 'Office Copier', options: { 'printer-make-and-model': 'Adobe PDF Converter' } },
];

const env = {
  ...process.env,
  FM_API_BASE: base,
  FM_E2E_DIR: outDir,
  FM_E2E_PRINT_DRYRUN: '1',
  FM_E2E_SHOW: '1', // a shown window paints reliably for capturePage (xvfb)
  FM_FAKE_PRINTERS: JSON.stringify(fakePrinters),
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'false',
};
const useXvfb = process.platform === 'linux' && !process.env.DISPLAY;
const cmd = useXvfb ? 'xvfb-run' : electron;
const args = useXvfb ? ['-a', '-s', '-screen 0 1440x900x24', electron, root] : [root];
if (process.env.FM_E2E_NO_SANDBOX === '1') args.push('--no-sandbox');

const child = spawn(cmd, args, { env, stdio: 'inherit' });
const code = await new Promise((r) => child.on('exit', r));
server.close();
console.log('mock server requests:\n  ' + state.log.join('\n  '));
try {
  console.log(readFileSync(join(outDir, 'e2e-results.json'), 'utf8'));
} catch {
  /* no results */
}
process.exit(code ?? 1);
