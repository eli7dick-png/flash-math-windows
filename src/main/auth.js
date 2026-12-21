'use strict';

/*
 * Netlify Identity (GoTrue) client for the main process.
 *
 *   POST {identity}/token   grant_type=password&username=&password=   -> tokens
 *   POST {identity}/token   grant_type=refresh_token&refresh_token=   -> tokens
 *   GET  {identity}/user    Authorization: Bearer <access_token>      -> user
 *   POST {identity}/logout  Authorization: Bearer <access_token>
 *
 * Tokens never reach the renderer. The refresh token is persisted encrypted
 * with Electron safeStorage (DPAPI on Windows). If OS encryption is not
 * available the session is kept in memory only and the user signs in again
 * next launch.
 */

const fs = require('node:fs');
const path = require('node:path');

class AuthError extends Error {
  constructor(message, { status = 0, code = '' } = {}) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}

/** Encrypted on-disk store for the session. `safeStorage` is injected for testability. */
class TokenStore {
  constructor({ dir, safeStorage, fileName = 'session.bin' }) {
    this.file = path.join(dir, fileName);
    this.safeStorage = safeStorage;
  }

  canPersist() {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  load() {
    if (!this.canPersist()) return null;
    try {
      const buf = fs.readFileSync(this.file);
      return JSON.parse(this.safeStorage.decryptString(buf));
    } catch {
      return null;
    }
  }

  save(session) {
    if (!this.canPersist()) return false;
    const data = {
      email: session.email,
      refresh_token: session.refresh_token,
      access_token: session.access_token,
      expires_at: session.expires_at,
    };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, this.safeStorage.encryptString(JSON.stringify(data)), { mode: 0o600 });
    return true;
  }

  clear() {
    try {
      fs.rmSync(this.file, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function friendlyAuthError(status, body) {
  const desc = String((body && (body.error_description || body.msg || body.error)) || '');
  if (/not confirmed/i.test(desc)) {
    return new AuthError('Please confirm your email first. Check your inbox for the confirmation link.', { status, code: 'unconfirmed' });
  }
  if (status === 400 || status === 401 || /invalid/i.test(desc)) {
    return new AuthError('That email and password do not match. Check them and try again.', { status, code: 'invalid' });
  }
  if (status === 429) return new AuthError('Too many attempts. Wait a minute and try again.', { status, code: 'rate' });
  return new AuthError(desc || `Sign-in failed (${status}).`, { status, code: 'server' });
}

class Auth {
  /**
   * @param {object} o
   * @param {string} o.identityUrl  e.g. https://site/.netlify/identity
   * @param {Function} o.fetch      fetch implementation (Electron net.fetch in the app)
   * @param {TokenStore} o.store
   * @param {number} [o.timeoutMs]
   * @param {Function} [o.now]
   */
  constructor({ identityUrl, fetch, store, timeoutMs = 30000, now = () => Date.now() }) {
    this.identityUrl = identityUrl.replace(/\/+$/, '');
    this.fetch = fetch;
    this.store = store;
    this.timeoutMs = timeoutMs;
    this.now = now;
    this.session = null; // { email, access_token, refresh_token, expires_at }
    this.refreshing = null;
  }

  async _request(pathname, init) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      return await this.fetch(this.identityUrl + pathname, { ...init, signal: ctrl.signal, cache: 'no-store' });
    } catch (e) {
      throw new AuthError(e.name === 'AbortError' ? 'The sign-in server took too long to answer.' : 'Could not reach the sign-in server. Check your internet connection.', { code: 'network' });
    } finally {
      clearTimeout(t);
    }
  }

  async _tokenGrant(params) {
    const res = await this._request('/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(params).toString(),
    });
    let body;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok || !body || !body.access_token) throw friendlyAuthError(res.status, body);
    return body;
  }

  _accept(tokens, email) {
    const expiresIn = Number(tokens.expires_in) || 3600;
    this.session = {
      email: email || (this.session && this.session.email) || '',
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token || (this.session && this.session.refresh_token) || '',
      expires_at: this.now() + expiresIn * 1000,
    };
    this.store && this.store.save(this.session);
    return this.session;
  }

  async signIn(email, password) {
    email = String(email || '').trim().toLowerCase();
    password = String(password || '');
    if (!email || !password) throw new AuthError('Enter your email and password.', { code: 'missing' });
    if (email.length > 254 || password.length > 1024) throw new AuthError('That email and password do not match.', { code: 'invalid' });
    const tokens = await this._tokenGrant({ grant_type: 'password', username: email, password });
    this._accept(tokens, email);
    // Read the canonical email from the user record (best effort).
    try {
      const user = await this.getUser();
      if (user && user.email) {
        this.session.email = String(user.email).toLowerCase();
        this.store && this.store.save(this.session);
      }
    } catch {
      /* not fatal */
    }
    return { email: this.session.email };
  }

  /** Restore a saved session at startup. Returns { signedIn, email }. */
  async restore() {
    const saved = this.store && this.store.load();
    if (!saved || !saved.refresh_token) return { signedIn: false };
    this.session = saved;
    try {
      await this.accessToken(); // refreshes if expired
      return { signedIn: true, email: this.session.email };
    } catch (e) {
      if (e.code === 'network') return { signedIn: true, email: this.session.email, offline: true };
      this.clear();
      return { signedIn: false };
    }
  }

  async refresh() {
    if (!this.session || !this.session.refresh_token) throw new AuthError('Please sign in.', { status: 401, code: 'signed-out' });
    if (!this.refreshing) {
      const rt = this.session.refresh_token;
      this.refreshing = this._tokenGrant({ grant_type: 'refresh_token', refresh_token: rt })
        .then((tokens) => this._accept(tokens))
        .catch((e) => {
          if (e.code !== 'network') this.clear();
          throw e.code === 'network' ? e : new AuthError('Your session expired. Please sign in again.', { status: 401, code: 'expired' });
        })
        .finally(() => {
          this.refreshing = null;
        });
    }
    return this.refreshing;
  }

  /** A valid access token, refreshed when it is within 60 s of expiry. */
  async accessToken({ force = false } = {}) {
    if (!this.session) throw new AuthError('Please sign in.', { status: 401, code: 'signed-out' });
    if (force || !this.session.access_token || this.session.expires_at - 60000 <= this.now()) {
      await this.refresh();
    }
    return this.session.access_token;
  }

  async getUser() {
    const token = await this.accessToken();
    const res = await this._request('/user', { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (!res.ok) throw new AuthError('Could not read your account.', { status: res.status });
    return res.json();
  }

  async signOut() {
    const token = this.session && this.session.access_token;
    this.clear();
    if (token) {
      try {
        await this._request('/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      } catch {
        /* best effort */
      }
    }
  }

  clear() {
    this.session = null;
    this.store && this.store.clear();
  }

  status() {
    return this.session ? { signedIn: true, email: this.session.email } : { signedIn: false };
  }
}

module.exports = { Auth, AuthError, TokenStore, friendlyAuthError };
