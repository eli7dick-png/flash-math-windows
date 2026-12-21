'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isAllowedExternal, isAppUrl, blockedShortcut, secureWebPreferences, CSP } = require('../src/main/security');
const { resolveAppPath, RENDERER_ROOT } = require('../src/main/protocol');
const path = require('node:path');

const SITE = 'https://flashmath-curriculum.netlify.app';

test('only the configured site and mailto open externally', () => {
  assert.ok(isAllowedExternal(`${SITE}/library`, SITE));
  assert.ok(isAllowedExternal('mailto:hello@flashmath.example', SITE));
  assert.ok(!isAllowedExternal('https://evil.example/', SITE));
  assert.ok(!isAllowedExternal('http://flashmath-curriculum.netlify.app/', SITE));
  assert.ok(!isAllowedExternal('file:///C:/Windows/system32/cmd.exe', SITE));
  assert.ok(!isAllowedExternal('javascript:alert(1)', SITE));
  assert.ok(!isAllowedExternal('not a url', SITE));
});

test('app urls', () => {
  assert.ok(isAppUrl('app://bundle/index.html'));
  assert.ok(!isAppUrl('app://other/index.html'));
  assert.ok(!isAppUrl('https://bundle/index.html'));
});

test('shortcuts: print/save always blocked, devtools only in production', () => {
  const k = (key, mods = {}) => ({ type: 'keyDown', key, ...mods });
  assert.equal(blockedShortcut(k('p', { control: true })), 'print');
  assert.equal(blockedShortcut(k('S', { control: true })), 'save');
  assert.equal(blockedShortcut(k('I', { control: true, shift: true })), 'devtools');
  assert.equal(blockedShortcut(k('F12')), 'devtools');
  assert.equal(blockedShortcut(k('F12'), { isDev: true }), null);
  assert.equal(blockedShortcut(k('p', { control: true }), { isDev: true }), 'print');
  assert.equal(blockedShortcut(k('a')), null);
  assert.equal(blockedShortcut({ type: 'keyUp', key: 'p', control: true }), null);
});

test('web preferences are locked down', () => {
  const wp = secureWebPreferences({ preload: '/x.js', isDev: false });
  assert.equal(wp.contextIsolation, true);
  assert.equal(wp.nodeIntegration, false);
  assert.equal(wp.sandbox, true);
  assert.equal(wp.devTools, false);
  assert.equal(wp.webviewTag, false);
  assert.match(CSP, /default-src 'none'/);
  assert.doesNotMatch(CSP, /unsafe-inline|'unsafe-eval'/);
});

test('app:// path resolution cannot escape the renderer folder', () => {
  assert.equal(resolveAppPath('app://bundle/index.html'), path.join(RENDERER_ROOT, 'index.html'));
  assert.equal(resolveAppPath('app://bundle/'), path.join(RENDERER_ROOT, 'index.html'));
  assert.equal(resolveAppPath('app://bundle/vendor/pdfjs/pdf.min.mjs'), path.join(RENDERER_ROOT, 'vendor/pdfjs/pdf.min.mjs'));
  // URL parsing collapses dot segments, and decoded %2e%2e / %2f are re-checked:
  // whatever comes out must stay inside the renderer folder.
  const inside = (r) => r === null || r.startsWith(RENDERER_ROOT + path.sep);
  for (const u of ['app://bundle/../main/main.js', 'app://bundle/%2e%2e/main/main.js', 'app://bundle/..%2fmain%2fmain.js', 'app://bundle/vendor/..%2f..%2f..%2fpackage.json', 'app://bundle/%2e%2e%5c%2e%2e%5cmain%5cmain.js']) {
    assert.ok(inside(resolveAppPath(u)), u);
  }
  assert.equal(resolveAppPath('app://bundle/..%2f..%2fmain%2fmain.js'), null);
  assert.equal(resolveAppPath('app://bundle/vendor/pdfjs/LICENSE'), null); // no extension -> not served
  assert.equal(resolveAppPath('app://evil/index.html'), null);
});
