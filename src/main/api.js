'use strict';

/*
 * Flash Math API client (main process only). Mirrors the website's contract:
 *
 *   GET  /api/library                         -> { user, active, maxPrints, docs[] }
 *   GET  /api/get-document?doc=ID              -> stamped PDF bytes
 *        headers: X-Prints-Remaining, X-Doc-Title (URI-encoded)
 *   GET  /api/print-document?doc=ID            -> { doc, used, allowed, remaining }   (no print consumed)
 *   POST /api/print-document  {"doc":"ID"}      -> stamped PDF with print serial (consumes one print)
 *        headers: X-Prints-Remaining, X-Prints-Allowed, X-Print-Id
 *        403 { code:'limit' } when the allowance is used up
 *
 * get-document and POST print-document require `X-Requested-With: viewer`.
 * Every call sends `Authorization: Bearer <GoTrue access token>`; a 401 triggers
 * one token refresh and retry.
 */

const DOC_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

class ApiError extends Error {
  constructor(message, { status = 0, code = '', data = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function validDocId(id) {
  return typeof id === 'string' && DOC_ID_RE.test(id);
}

async function errorFrom(res) {
  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const msg = (body && body.error) || `Request failed (${res.status}).`;
  return new ApiError(msg, { status: res.status, code: (body && body.code) || '', data: body });
}

function numHeader(res, name) {
  const v = res.headers.get(name);
  if (v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

class Api {
  constructor({ apiUrl, auth, fetch, timeoutMs = 30000, appVersion = '0.0.0' }) {
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.auth = auth;
    this.fetch = fetch;
    this.timeoutMs = timeoutMs;
    this.userAgentTag = `FlashMathWindows/${appVersion}`;
  }

  async _call(pathname, { method = 'GET', body, viewer = false, retry = true } = {}) {
    const token = await this.auth.accessToken();
    const headers = { Authorization: `Bearer ${token}`, Accept: '*/*', 'X-Client': this.userAgentTag };
    if (viewer) headers['X-Requested-With'] = 'viewer';
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res;
    try {
      res = await this.fetch(this.apiUrl + pathname, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new ApiError(e.name === 'AbortError' ? 'The server took too long to answer.' : 'Could not reach Flash Math. Check your internet connection.', { code: 'network' });
    } finally {
      clearTimeout(t);
    }
    if (res.status === 401 && retry) {
      await this.auth.accessToken({ force: true }); // throws AuthError(expired) if refresh fails
      return this._call(pathname, { method, body, viewer, retry: false });
    }
    if (res.status === 401) throw new ApiError('Your session expired. Please sign in again.', { status: 401, code: 'expired' });
    return res;
  }

  async library() {
    const res = await this._call('/library');
    if (!res.ok) throw await errorFrom(res);
    return res.json();
  }

  async getDocument(docId) {
    if (!validDocId(docId)) throw new ApiError('Unknown document.', { status: 400 });
    const res = await this._call(`/get-document?doc=${encodeURIComponent(docId)}`, { viewer: true });
    if (!res.ok) throw await errorFrom(res);
    const titleHeader = res.headers.get('X-Doc-Title');
    let title = docId;
    if (titleHeader) {
      try {
        title = decodeURIComponent(titleHeader);
      } catch {
        title = titleHeader;
      }
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { bytes, title, remaining: numHeader(res, 'X-Prints-Remaining') };
  }

  /** Read the allowance without printing. */
  async printAllowance(docId) {
    if (!validDocId(docId)) throw new ApiError('Unknown document.', { status: 400 });
    const res = await this._call(`/print-document?doc=${encodeURIComponent(docId)}`);
    if (!res.ok) throw await errorFrom(res);
    return res.json(); // { doc, used, allowed, remaining, ... }
  }

  /** Consume one print. Resolves with the stamped PDF only if the server approved it. */
  async printDocument(docId) {
    if (!validDocId(docId)) throw new ApiError('Unknown document.', { status: 400 });
    const res = await this._call('/print-document', { method: 'POST', body: { doc: docId }, viewer: true });
    if (!res.ok) throw await errorFrom(res);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length < 5 || String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') {
      throw new ApiError('The server sent an unexpected response.', { status: res.status, code: 'bad-pdf' });
    }
    return {
      bytes,
      remaining: numHeader(res, 'X-Prints-Remaining'),
      allowed: numHeader(res, 'X-Prints-Allowed'),
      printId: res.headers.get('X-Print-Id') || '',
    };
  }
}

module.exports = { Api, ApiError, validDocId, DOC_ID_RE };
