'use strict';

// Auth + Api against the mock server (same contract as the live functions).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeServer, createState, USER } = require('./mock-server');
const { Auth, TokenStore } = require('../src/main/auth');
const { Api } = require('../src/main/api');
const { loadConfig } = require('../src/main/config');

// Reversible fake of Electron safeStorage.
const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').toString('base64').split('').reverse().join('')),
  decryptString: (b) => Buffer.from(b.toString().split('').reverse().join(''), 'base64').toString('utf8'),
};

let server;
let base;
let state;
test.before(async () => {
  state = createState();
  server = makeServer(state);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function setup(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-'))) {
  const cfg = loadConfig({ isPackaged: false, env: { FM_API_BASE: base } });
  const store = new TokenStore({ dir, safeStorage: fakeSafeStorage });
  const auth = new Auth({ identityUrl: cfg.identityUrl, fetch, store });
  const api = new Api({ apiUrl: cfg.apiUrl, auth, fetch });
  return { cfg, store, auth, api, dir };
}

test('config: env override only when unpackaged; https enforced', () => {
  assert.equal(loadConfig({ isPackaged: true, env: { FM_API_BASE: 'http://127.0.0.1:1' } }).apiBase, 'https://flashmath-curriculum.netlify.app');
  const c = loadConfig({ isPackaged: false, env: { FM_API_BASE: 'http://127.0.0.1:9/' } });
  assert.equal(c.identityUrl, 'http://127.0.0.1:9/.netlify/identity');
  assert.equal(c.apiUrl, 'http://127.0.0.1:9/api');
  assert.equal(c.links.forgotPassword, 'http://127.0.0.1:9/library');
  assert.throws(() => loadConfig({ isPackaged: false, env: { FM_API_BASE: 'http://evil.example' } }));
});

test('bad password gives a friendly error', async () => {
  const { auth } = setup();
  await assert.rejects(auth.signIn(USER.email, 'nope'), (e) => e.code === 'invalid' && /do not match/.test(e.message));
  await assert.rejects(auth.signIn('', ''), (e) => e.code === 'missing');
});

test('sign in, persist encrypted, restore, library, print limit', async () => {
  const s = setup();
  const r = await s.auth.signIn(USER.email.toUpperCase(), USER.password);
  assert.equal(r.email, USER.email);
  const raw = fs.readFileSync(path.join(s.dir, 'session.bin'), 'utf8');
  assert.ok(!raw.includes('refresh_token'), 'session file is not plaintext');

  // restore in a "new launch"
  const s2 = setup(s.dir);
  assert.deepEqual(await s2.auth.restore(), { signedIn: true, email: USER.email });

  const lib = await s2.api.library();
  assert.equal(lib.active, true);
  assert.equal(lib.maxPrints, 2);
  const doc = await s2.api.getDocument('alg1-u01');
  assert.match(doc.title, /Algebra 1/);
  assert.equal(doc.remaining, 2);
  assert.equal(String.fromCharCode(...doc.bytes.slice(0, 5)), '%PDF-');

  const p1 = await s2.api.printDocument('geo-u01');
  assert.equal(p1.remaining, 1);
  assert.match(p1.printId, /^[0-9A-F]{6}$/);
  const p2 = await s2.api.printDocument('geo-u01');
  assert.equal(p2.remaining, 0);
  await assert.rejects(s2.api.printDocument('geo-u01'), (e) => e.code === 'limit' && e.status === 403);
  assert.deepEqual(await s2.api.printAllowance('geo-u01'), { doc: 'geo-u01', used: 2, allowed: 2, remaining: 0 });

  await assert.rejects(s2.api.getDocument('../etc/passwd'), /Unknown document/);
});

test('expired access token is refreshed once and the call retried', async () => {
  const s = setup();
  await s.auth.signIn(USER.email, USER.password);
  state.tokens.clear(); // server forgets the access token -> 401
  const lib = await s.api.library();
  assert.equal(lib.active, true);
  // refresh token revoked too -> session expired, store cleared
  state.tokens.clear();
  state.refresh.clear();
  await assert.rejects(s.api.library(), (e) => e.code === 'expired');
  assert.equal(s.auth.status().signedIn, false);
  assert.ok(!fs.existsSync(path.join(s.dir, 'session.bin')));
});

test('without OS encryption nothing is written to disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-'));
  const store = new TokenStore({ dir, safeStorage: { isEncryptionAvailable: () => false } });
  const cfg = loadConfig({ isPackaged: false, env: { FM_API_BASE: base } });
  const auth = new Auth({ identityUrl: cfg.identityUrl, fetch, store });
  await auth.signIn(USER.email, USER.password);
  assert.equal(auth.status().signedIn, true);
  assert.deepEqual(fs.readdirSync(dir), []);
});
