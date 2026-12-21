'use strict';

/*
 * Local stand-in for the live site's Identity + API, following the contract in
 * flash-math-site/netlify/functions/*.js. For screenshots and manual testing:
 *
 *   npm run mock                      # http://127.0.0.1:8787
 *   FM_API_BASE=http://127.0.0.1:8787 npm run dev
 *
 * Login: ms.rivera@lincolnhs.org / correct-horse   (any other password -> 400)
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');

const USER = { email: 'ms.rivera@lincolnhs.org', password: 'correct-horse', school: 'Lincoln High School' };
const MAX_PRINTS = 2;
const SAMPLE = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.pdf'));

const COURSES = [
  ['alg1', 'Algebra 1', ['Foundations of Algebra', 'Linear Equations & Inequalities', 'Functions', 'Linear Functions & Graphs', 'Systems of Equations & Inequalities', 'Exponents & Exponential Functions']],
  ['geo', 'Geometry', ['Tools of Geometry', 'Reasoning & Proof', 'Parallel & Perpendicular Lines', 'Transformations', 'Congruent Triangles']],
  ['alg2', 'Algebra 2', ['Functions & Transformations', 'Quadratics & Complex Numbers', 'Polynomial Functions', 'Rational Expressions & Functions']],
  ['pre', 'Precalculus', ['Functions & Their Graphs', 'Polynomial & Rational Functions', 'Exponential & Logarithmic Models', 'Trigonometric Functions']],
];
const LIVE = new Set(['alg1-u01', 'alg1-u02', 'geo-u01', 'alg2-u01', 'pre-u01']);

function units() {
  const out = [];
  for (const [id, name, titles] of COURSES) {
    titles.forEach((title, i) => out.push({ id: `${id}-u${String(i + 1).padStart(2, '0')}`, courseId: id, course: name, unit: i + 1, title }));
  }
  return out;
}

function createState() {
  return { tokens: new Map(), refresh: new Map(), used: new Map(), log: [] };
}

async function stamp(bytes, label) {
  const doc = await PDFDocument.load(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const line = `Licensed to ${USER.email} \u00B7 ${USER.school} \u00B7 ${new Date().toISOString().slice(0, 10)} \u00B7 Do not copy${label ? ` \u00B7 ${label}` : ''}`;
  for (const page of doc.getPages()) {
    const { height } = page.getSize();
    for (let y = -height; y < height * 1.5; y += 90) {
      page.drawText(`${USER.email} \u00B7 ${USER.school}`, { x: 20, y, size: 11, font, color: rgb(0.07, 0.13, 0.23), opacity: 0.09, rotate: degrees(38) });
    }
    page.drawText(line, { x: 24, y: 14, size: 7, font, color: rgb(0.3, 0.3, 0.35) });
  }
  return doc.save();
}

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body) || body instanceof Uint8Array;
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': isBuf ? 'application/pdf' : 'application/json', ...headers });
  res.end(isBuf ? Buffer.from(body) : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function makeServer(state = createState()) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    state.log.push(`${req.method} ${p}${url.search}`);
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const authed = state.tokens.has(token);

    try {
      // ---- GoTrue ----
      if (p === '/.netlify/identity/token' && req.method === 'POST') {
        const form = new URLSearchParams(await readBody(req));
        if (form.get('grant_type') === 'password') {
          if (form.get('username') !== USER.email || form.get('password') !== USER.password) {
            return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid email or password' });
          }
        } else if (form.get('grant_type') === 'refresh_token') {
          if (!state.refresh.has(form.get('refresh_token'))) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
          state.refresh.delete(form.get('refresh_token'));
        } else {
          return send(res, 400, { error: 'unsupported_grant_type' });
        }
        const at = crypto.randomBytes(16).toString('hex');
        const rt = crypto.randomBytes(16).toString('hex');
        state.tokens.set(at, USER.email);
        state.refresh.set(rt, USER.email);
        return send(res, 200, { access_token: at, token_type: 'bearer', expires_in: 3600, refresh_token: rt });
      }
      if (p === '/.netlify/identity/user') {
        if (!authed) return send(res, 401, { msg: 'Invalid token' });
        return send(res, 200, { email: USER.email, user_metadata: { school: USER.school } });
      }
      if (p === '/.netlify/identity/logout') {
        state.tokens.delete(token);
        res.writeHead(204);
        return res.end();
      }

      // ---- API ----
      if (!p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
      if (!authed) return send(res, 401, { error: 'Please sign in.' });
      const viewer = req.headers['x-requested-with'] === 'viewer';

      if (p === '/api/library' && req.method === 'GET') {
        const docs = units().map((u) => {
          const used = state.used.get(u.id) || 0;
          return { ...u, available: LIVE.has(u.id), printsUsed: used, printsAllowed: MAX_PRINTS, printsRemaining: Math.max(0, MAX_PRINTS - used) };
        });
        return send(res, 200, {
          user: { email: USER.email, name: '', school: USER.school, subscription: 'active', subscriptionStatus: 'active', hasBilling: true },
          active: true,
          maxPrints: MAX_PRINTS,
          docs,
        });
      }
      const docId = url.searchParams.get('doc');
      if (p === '/api/get-document') {
        if (!viewer) return send(res, 400, { error: 'Open documents from the library.' });
        if (!LIVE.has(docId)) return send(res, 404, { error: 'This unit is not available yet.' });
        const u = units().find((x) => x.id === docId);
        const used = state.used.get(docId) || 0;
        return send(res, 200, await stamp(SAMPLE), {
          'X-Prints-Remaining': String(MAX_PRINTS - used),
          'X-Doc-Title': encodeURIComponent(`${u.course} \u00B7 Unit ${u.unit}: ${u.title}`),
        });
      }
      if (p === '/api/print-document' && req.method === 'GET') {
        const used = state.used.get(docId) || 0;
        return send(res, 200, { doc: docId, used, allowed: MAX_PRINTS, remaining: Math.max(0, MAX_PRINTS - used) });
      }
      if (p === '/api/print-document' && req.method === 'POST') {
        if (!viewer) return send(res, 400, { error: 'Print from the library viewer.' });
        const body = JSON.parse((await readBody(req)) || '{}');
        if (!LIVE.has(body.doc)) return send(res, 404, { error: 'This unit is not available yet.' });
        const used = state.used.get(body.doc) || 0;
        if (used >= MAX_PRINTS) {
          return send(res, 403, { error: 'You have used all prints for this unit. Ask your administrator for more.', code: 'limit', used, allowed: MAX_PRINTS, remaining: 0 });
        }
        state.used.set(body.doc, used + 1);
        const printId = crypto.randomBytes(3).toString('hex').toUpperCase();
        return send(res, 200, await stamp(SAMPLE, `Print ${used + 1} of ${MAX_PRINTS} \u00B7 ID ${printId}`), {
          'X-Prints-Remaining': String(MAX_PRINTS - used - 1),
          'X-Prints-Allowed': String(MAX_PRINTS),
          'X-Print-Id': printId,
        });
      }
      return send(res, 405, { error: 'Method not allowed' });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8787);
  makeServer().listen(port, '127.0.0.1', () => console.log(`mock Flash Math API on http://127.0.0.1:${port}`));
}

module.exports = { makeServer, createState, USER, MAX_PRINTS };
