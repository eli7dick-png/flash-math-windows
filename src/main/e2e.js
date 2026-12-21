'use strict';

/*
 * Automated screenshot run (unpackaged dev builds only; main.js loads this
 * file only when FM_E2E_DIR is set and app.isPackaged is false).
 * Drives the real UI against the mock server and saves PNGs to FM_E2E_DIR.
 *
 * Note: capturePage() works here because setContentProtection is a no-op on
 * Linux. On Windows the same captures come back black, which is the point.
 */

const fs = require('node:fs');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let outDir = '';
const log = (...a) => console.log('[e2e]', ...a);

async function waitFor(wc, expr, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if (await wc.executeJavaScript(`Boolean(${expr})`)) return true;
    } catch {
      /* page not ready */
    }
    await sleep(150);
  }
  throw new Error(`timeout waiting for: ${expr}`);
}

async function shot(win, name) {
  await sleep(400);
  const img = await win.webContents.capturePage();
  const file = path.join(outDir, `${name}.png`);
  fs.writeFileSync(file, img.toPNG());
  log('saved', file, img.getSize());
  return file;
}

async function capturePrintWindow(win) {
  if (!outDir) return;
  try {
    const img = await win.webContents.capturePage();
    const file = path.join(outDir, 'print-render.png');
    fs.writeFileSync(file, img.toPNG());
    log('saved', file, img.getSize());
  } catch (e) {
    log('print window capture failed:', e.message);
  }
}

async function run({ app, mainWindow, printers, dir }) {
  outDir = dir;
  fs.mkdirSync(outDir, { recursive: true });
  const wc = mainWindow.webContents;
  const results = { ok: false, steps: [] };
  const step = (name, extra = {}) => {
    results.steps.push({ name, ...extra });
    log('step', name, JSON.stringify(extra));
  };
  const consoleProblems = [];
  wc.on('console-message', (e) => {
    const level = e.level !== undefined ? e.level : 0;
    if (level === 'warning' || level === 'error' || level >= 2) consoleProblems.push(String(e.message).slice(0, 300));
  });
  try {
    await new Promise((r) => (wc.isLoading() ? wc.once('did-finish-load', r) : r()));
    await waitFor(wc, "document.body.dataset.ready === '1'");
    mainWindow.setSize(1240, 820);

    // 0. security probes (renderer has no Node, no network, CSP blocks inline/eval)
    const probe = await wc.executeJavaScript(`(async () => {
      const r = {};
      r.require = typeof window.require; r.process = typeof window.process; r.fmKeys = Object.keys(window.fm || {}).sort().join(',');
      try { await fetch('https://example.com/', { mode: 'no-cors' }); r.externalFetch = 'ALLOWED'; } catch (e) { r.externalFetch = 'blocked'; }
      try { eval('1'); r.eval = 'ALLOWED'; } catch (e) { r.eval = 'blocked'; }
      const s = document.createElement('script'); s.textContent = 'window.__inl = 1'; document.head.appendChild(s);
      r.inlineScript = window.__inl ? 'ALLOWED' : 'blocked';
      return r; })()`);
    step('security-probe', probe);
    step('content-protection-requested', { note: 'setContentProtection(true) called; no-op on Linux, black capture on Windows 10 2004+' });
    step('devtools', { opened: wc.isDevToolsOpened(), allowed: Boolean(wc.getLastWebPreferences && wc.getLastWebPreferences().devTools) });

    // 1. sign in screen
    await waitFor(wc, "!document.getElementById('view-signin').hidden");
    step('signin-visible');
    await shot(mainWindow, '01-signin');

    // 2. wrong password -> friendly error
    await wc.executeJavaScript(`
      document.getElementById('signin-email').value = 'ms.rivera@lincolnhs.org';
      document.getElementById('signin-password').value = 'wrong';
      document.getElementById('signin-form').requestSubmit();`);
    await waitFor(wc, "!document.getElementById('signin-error').hidden");
    const errText = await wc.executeJavaScript("document.getElementById('signin-error').textContent");
    step('bad-password-error', { errText });
    await shot(mainWindow, '02-signin-error');

    // 3. sign in -> library
    await wc.executeJavaScript(`
      document.getElementById('signin-password').value = 'correct-horse';
      document.getElementById('signin-form').requestSubmit();`);
    await waitFor(wc, "document.querySelectorAll('.unit').length > 0");
    const units = await wc.executeJavaScript("[document.querySelectorAll('.unit').length, document.querySelectorAll('.unit.live').length]");
    step('library', { units: units[0], live: units[1] });
    await shot(mainWindow, '03-library');

    // 4. viewer
    await wc.executeJavaScript("document.querySelector('.unit.live').click()");
    await waitFor(wc, "document.querySelector('.page-canvas[data-rendered]')", 30000);
    const viewer = await wc.executeJavaScript(
      "({ title: document.getElementById('doc-title').firstChild.textContent, pages: document.querySelectorAll('.page-canvas').length, print: document.getElementById('print-btn').textContent })"
    );
    step('viewer', viewer);
    await shot(mainWindow, '04-viewer');

    // 5. print dialog (fake printers: physical ones listed, virtual hidden)
    await wc.executeJavaScript("document.getElementById('print-btn').click()");
    await waitFor(wc, "document.querySelectorAll('#pd-printers .printer').length > 0 || !document.getElementById('pd-empty').hidden");
    await sleep(300);
    const listed = await wc.executeJavaScript("[...document.querySelectorAll('#pd-printers .printer .pn')].map(e => e.textContent)");
    step('print-dialog', { listed });
    await shot(mainWindow, '05-print-dialog');

    // 6. print (dry run: server consumes a print, hidden window renders, print() skipped)
    if (process.env.FM_E2E_PRINT_DRYRUN === '1' && listed.length) {
      await wc.executeJavaScript("document.getElementById('pd-print').click()");
      await waitFor(wc, "!document.getElementById('print-dialog').open", 60000);
      const after = await wc.executeJavaScript("({ btn: document.getElementById('print-btn').textContent, toast: document.getElementById('toast').textContent })");
      step('printed-dry-run', after);
      await shot(mainWindow, '06-after-print');
    }

    // 7. library refresh shows the updated count
    await wc.executeJavaScript("document.getElementById('back-btn').click()");
    await waitFor(wc, "!document.getElementById('view-library').hidden");
    await wc.executeJavaScript("document.getElementById('refresh-btn').click()");
    await waitFor(wc, "document.querySelectorAll('.unit').length > 0");
    const firstCount = await wc.executeJavaScript("document.querySelector('.unit.live .prints').textContent");
    step('library-after-print', { firstCount });

    // 8. second print uses the last one -> "No prints left"
    if (process.env.FM_E2E_PRINT_DRYRUN === '1') {
      await wc.executeJavaScript("document.querySelector('.unit.live').click()");
      await waitFor(wc, "document.querySelector('.page-canvas[data-rendered]')", 30000);
      await wc.executeJavaScript("document.getElementById('print-btn').click()");
      await waitFor(wc, "document.querySelectorAll('#pd-printers .printer').length > 0");
      await wc.executeJavaScript("document.getElementById('pd-print').click()");
      await waitFor(wc, "!document.getElementById('print-dialog').open", 60000);
      const btn = await wc.executeJavaScript("document.getElementById('print-btn').textContent + '|' + document.getElementById('print-btn').disabled");
      step('second-print-limit-reached', { btn });
      await shot(mainWindow, '07-no-prints-left');
    }

    // 9. only virtual printers installed -> explanation, nothing counted
    if (printers && printers.fakePrinters) {
      printers.fakePrinters = printers.fakePrinters.filter((p) => /pdf|xps|onenote|fax/i.test(p.name + JSON.stringify(p.options || {})));
      await wc.executeJavaScript("document.getElementById('back-btn').click()");
      await waitFor(wc, "!document.getElementById('view-library').hidden");
      await wc.executeJavaScript("[...document.querySelectorAll('.unit.live')][1].click()");
      await waitFor(wc, "document.querySelector('.page-canvas[data-rendered]')", 30000);
      await wc.executeJavaScript("document.getElementById('print-btn').click()");
      await waitFor(wc, "!document.getElementById('pd-empty').hidden");
      const txt = await wc.executeJavaScript("document.getElementById('pd-empty').textContent");
      const disabled = await wc.executeJavaScript("document.getElementById('pd-print').disabled");
      step('no-physical-printer', { txt, printDisabled: disabled });
      await shot(mainWindow, '08-no-physical-printer');
    }
    results.consoleProblems = consoleProblems;
    results.ok = true;
  } catch (e) {
    results.error = e.message;
    log('FAILED:', e.stack || e.message);
    try {
      await shot(mainWindow, 'zz-failure');
    } catch {
      /* ignore */
    }
  }
  fs.writeFileSync(path.join(outDir, 'e2e-results.json'), JSON.stringify(results, null, 2));
  log('done', results.ok ? 'OK' : 'FAILED');
  setTimeout(() => app.exit(results.ok ? 0 : 1), 200);
}

module.exports = { run, capturePrintWindow };
