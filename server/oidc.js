import { createHash, randomBytes } from 'node:crypto';
import { parseLogin } from './abs.js';

const TIMEOUT_MS = 15000;

function oidcError() {
  const err = new Error('Sign-in unavailable');
  err.status = 503;
  return err;
}

function isMissing(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function isLoopback(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

function parsePublicUrl(value, { rootOnly = false } = {}) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.includes('?') || trimmed.includes('#')) return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.search || url.hash) return null;
  const protocolOk = url.protocol === 'https:' ||
    (url.protocol === 'http:' && isLoopback(url.hostname));
  if (!protocolOk) return null;
  if (rootOnly && url.pathname !== '/') return null;
  return url;
}

function normalizeAbsBase(value) {
  const url = parsePublicUrl(value);
  if (!url) return null;
  let path = url.pathname;
  while (path.endsWith('/')) path = path.slice(0, -1);
  return `${url.origin}${path}`;
}

function cancelBody(res) {
  try {
    if (res && res.body && typeof res.body.cancel === 'function') {
      const result = res.body.cancel();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }
  } catch {
    // ignore cancellation failures
  }
}

function extractCookie(res) {
  let raw;
  try {
    raw = res && res.headers && typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [];
  } catch {
    return '';
  }
  if (!Array.isArray(raw)) return '';
  const pairs = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const semi = item.indexOf(';');
    const pair = (semi === -1 ? item : item.slice(0, semi)).trim();
    if (!pair || /[\r\n]/.test(pair)) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    if (!pair.slice(0, eq).trim()) continue;
    pairs.push(pair);
  }
  return pairs.join('; ');
}

function isValidProviderUrl(location) {
  let url;
  try {
    url = new URL(location);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const protocolOk = url.protocol === 'https:' ||
    (url.protocol === 'http:' && isLoopback(url.hostname));
  if (!protocolOk) return null;
  return url;
}

export function createOidc(lfgPublicUrl, absPublicUrl) {
  if (isMissing(lfgPublicUrl)) return null;

  const lfgUrl = parsePublicUrl(lfgPublicUrl, { rootOnly: true });
  const lfgOrigin = lfgUrl ? lfgUrl.origin : null;
  const absBase = normalizeAbsBase(absPublicUrl);

  function requireConfig() {
    if (!lfgOrigin || !absBase) throw oidcError();
    return { lfgOrigin, absBase };
  }

  async function start() {
    const { lfgOrigin, absBase } = requireConfig();
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const redirectUri = `${lfgOrigin}/api/oidc/callback`;
    const query = new URLSearchParams({
      response_type: 'code',
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });

    let res;
    try {
      res = await globalThis.fetch(`${absBase}/auth/openid?${query}`, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw oidcError();
    }
    if (!res || typeof res.status !== 'number' || res.status < 300 || res.status >= 400) {
      cancelBody(res);
      throw oidcError();
    }

    const locationHeader = res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('location')
      : null;
    const cookie = extractCookie(res);
    cancelBody(res);

    if (typeof locationHeader !== 'string' || !locationHeader) throw oidcError();
    const providerUrl = isValidProviderUrl(locationHeader);
    if (!providerUrl) throw oidcError();
    const states = providerUrl.searchParams.getAll('state');
    if (states.length !== 1 || states[0] !== state) throw oidcError();

    return {
      url: locationHeader,
      state,
      verifier,
      cookie,
    };
  }

  async function finish(flow, code) {
    const { absBase } = requireConfig();
    if (!flow || typeof flow !== 'object') throw oidcError();
    if (typeof flow.state !== 'string' || !flow.state) throw oidcError();
    if (typeof flow.verifier !== 'string' || !flow.verifier) throw oidcError();
    if (typeof code !== 'string' || !code) throw oidcError();

    const query = new URLSearchParams({
      code,
      state: flow.state,
      code_verifier: flow.verifier,
    });
    const headers = {
      accept: 'application/json',
      'x-return-tokens': 'true',
    };
    if (typeof flow.cookie === 'string' && flow.cookie) {
      headers.cookie = flow.cookie;
    }

    let res;
    try {
      res = await globalThis.fetch(`${absBase}/auth/openid/callback?${query}`, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw oidcError();
    }
    if (!res || typeof res.status !== 'number') throw oidcError();
    if (res.status < 200 || res.status >= 300) {
      cancelBody(res);
      throw oidcError();
    }

    let body;
    try {
      const text = await res.text();
      body = JSON.parse(text);
    } catch {
      cancelBody(res);
      throw oidcError();
    }

    try {
      return parseLogin(body);
    } catch {
      throw oidcError();
    }
  }

  return { start, finish };
}
