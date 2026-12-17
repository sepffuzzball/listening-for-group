import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';

const { equal: eq, ok, deepEqual: deq } = assert;

const AUTH_URL = 'https://auth.example/authorize';
const VERIFIER = 'oidc-verifier-secret';
const OIDC_TOKEN_SECRET = 'oidc-access-token-secret';
const CODE = 'oidc-auth-code-123';
const OIDC_USER = { id: 'u-oidc', name: 'OIDC User' };

function createOidc() {
  const starts = [];
  const finishes = [];
  let failNext = false;

  return {
    starts,
    finishes,
    failNext() { failNext = true; },
    start() {
      const flow = {
        url: AUTH_URL,
        state: 'state-' + randomBytes(8).toString('hex'),
        verifier: VERIFIER
      };
      starts.push(flow);
      return flow;
    },
    finish(flow, code) {
      finishes.push({ flow, code });
      if (failNext) {
        failNext = false;
        throw new Error('oidc upstream exploded');
      }
      return {
        user: { ...OIDC_USER },
        token: { accessToken: OIDC_TOKEN_SECRET }
      };
    }
  };
}

function jar(base) {
  const cookies = new Map();
  async function request(path, method = 'GET', body, extra) {
    const headers = new Headers(extra);
    if (cookies.size) {
      headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    }
    if (method === 'POST') {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(body ?? {});
    }
    const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
    for (const raw of res.headers.getSetCookie()) {
      const [pair] = raw.split(';');
      const idx = pair.indexOf('=');
      if (idx < 1) continue;
      const key = pair.slice(0, idx);
      const value = pair.slice(idx + 1);
      if (!value || /max-age\s*=\s*0/i.test(raw)) cookies.delete(key);
      else cookies.set(key, value);
    }
    return res;
  }
  return {
    get: (path, headers) => request(path, 'GET', undefined, headers),
    post: (path, body, headers) => request(path, 'POST', body, headers),
    cookie: (name) => cookies.get(name)
  };
}

async function setup(t, oidc) {
  const db = new DatabaseSync(':memory:');
  const options = oidc ? { abs: {}, db, secure: false, oidc } : { abs: {}, db, secure: false };
  const app = createApp(options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    app.locals.closeSessions?.();
    await app.locals.rooms?.close?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  return { base };
}

function callbackPath(state, code = CODE) {
  return `/api/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
}

function assertFailedRedirect(res, storedPath) {
  ok(res.status === 302 || res.status === 303, `expected redirect, got ${res.status}`);
  const location = res.headers.get('location');
  const allowed = storedPath && storedPath !== '/'
    ? [`${storedPath}?signin=failed`, '/?signin=failed']
    : ['/?signin=failed'];
  ok(allowed.includes(location), `expected ${allowed.join(' or ')}, got ${location}`);
  return location;
}

function assertNoSecrets(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  ok(!text.includes(OIDC_TOKEN_SECRET), `${label} leaked access token`);
  ok(!text.includes(VERIFIER), `${label} leaked verifier`);
  ok(!text.includes('accessToken'), `${label} exposed accessToken`);
  ok(!text.includes('verifier'), `${label} exposed verifier field`);
}

function assertFlowVerifier(flow) {
  const verifier = typeof flow === 'string' ? flow : flow && flow.verifier;
  eq(verifier, VERIFIER);
}

async function startLogin(j, oidc, returnTo) {
  const res = await j.post('/api/oidc/start', { returnTo });
  eq(res.status, 200);
  const body = await res.json();
  deq(body, { url: AUTH_URL });
  assertNoSecrets(body, 'start response');
  const started = oidc.starts.at(-1);
  ok(started && started.state, 'oidc.start did not yield state');
  return started.state;
}

test('happy OIDC login rotates sid, lands on returnTo, and /api/me hides secrets', async (t) => {
  const oidc = createOidc();
  const { base } = await setup(t, oidc);
  const j = jar(base);

  let res = await j.get('/api/me');
  eq(res.status, 200);
  let me = await res.json();
  eq(me.user, null);
  eq(me.oidc, true);

  const state = await startLogin(j, oidc, '/room/abc');
  const sidBefore = j.cookie('sid');
  ok(sidBefore, 'missing session cookie before callback');

  res = await j.get(callbackPath(state));
  eq(res.status, 303);
  eq(res.headers.get('location'), '/room/abc');

  const sidAfter = j.cookie('sid');
  ok(sidAfter, 'missing session cookie after callback');
  ok(sidAfter !== sidBefore, 'session id was not rotated');

  eq(oidc.finishes.length, 1);
  eq(oidc.finishes[0].code, CODE);
  assertFlowVerifier(oidc.finishes[0].flow);

  res = await j.get('/api/me');
  eq(res.status, 200);
  me = await res.json();
  eq(me.oidc, true);
  eq(me.user.id, OIDC_USER.id);
  eq(me.user.name, OIDC_USER.name);
  deq(me.history, []);
  assertNoSecrets(me, '/api/me');

  const old = await fetch(base + '/api/me', {
    headers: { cookie: `sid=${sidBefore}` },
    redirect: 'manual'
  });
  eq(old.status, 200);
  assertNoSecrets(old.headers.get('set-cookie') || '', 'old sid cookie');
  eq((await old.json()).user, null);
});

test('OIDC disabled: /api/me reports false and start returns 404', async (t) => {
  const { base } = await setup(t);
  const j = jar(base);

  let res = await j.get('/api/me');
  eq(res.status, 200);
  eq((await res.json()).oidc, false);

  res = await j.post('/api/oidc/start', { returnTo: '/' });
  eq(res.status, 404);
});

test('unsafe returnTo is rejected with 400 and safe paths are accepted', async (t) => {
  const oidc = createOidc();
  const { base } = await setup(t, oidc);
  const j = jar(base);

  for (const bad of ['//evil.example', 'https://evil.example/path', 'javascript:alert(1)']) {
    const res = await j.post('/api/oidc/start', { returnTo: bad });
    eq(res.status, 400, `expected 400 for ${bad}`);
  }
  eq(oidc.starts.length, 0);

  await startLogin(j, oidc, '/');
  eq(oidc.starts.length, 1);
});

test('wrong state is denied without exchanging and redirects safely', async (t) => {
  const oidc = createOidc();
  const { base } = await setup(t, oidc);
  const j = jar(base);

  eq((await j.get('/api/me')).status, 200);
  const state = await startLogin(j, oidc, '/room/wrong');

  const res = await j.get(callbackPath(state + '-bad'));
  assertFailedRedirect(res, '/room/wrong');
  eq(oidc.finishes.length, 0);
  eq((await (await j.get('/api/me')).json()).user, null);
});

test('foreign session cannot complete another session flow', async (t) => {
  const oidc = createOidc();
  const { base } = await setup(t, oidc);
  const a = jar(base);
  const b = jar(base);

  eq((await a.get('/api/me')).status, 200);
  eq((await b.get('/api/me')).status, 200);
  ok(a.cookie('sid') !== b.cookie('sid'));

  const state = await startLogin(a, oidc, '/room/a');
  const res = await b.get(callbackPath(state));
  assertFailedRedirect(res, '/room/a');

  const me = await (await b.get('/api/me')).json();
  eq(me.user, null);
  eq(me.oidc, true);
});

test('replayed callback is denied after successful login', async (t) => {
  const oidc = createOidc();
  const { base } = await setup(t, oidc);
  const j = jar(base);

  eq((await j.get('/api/me')).status, 200);
  const state = await startLogin(j, oidc, '/room/replay');
  let res = await j.get(callbackPath(state));
  eq(res.status, 303);
  eq(res.headers.get('location'), '/room/replay');

  res = await j.get(callbackPath(state));
  assertFailedRedirect(res, '/room/replay');

  const me = await (await j.get('/api/me')).json();
  eq(me.user.id, OIDC_USER.id);
  eq(me.oidc, true);
  assertNoSecrets(me, '/api/me after replay');
});

test('upstream finish failure redirects safely and leaves session signed out', async (t) => {
  const oidc = createOidc();
  const { base } = await setup(t, oidc);
  const j = jar(base);

  eq((await j.get('/api/me')).status, 200);
  const state = await startLogin(j, oidc, '/room/boom');
  oidc.failNext();

  const res = await j.get(callbackPath(state));
  const location = assertFailedRedirect(res, '/room/boom');
  ok(!location.includes('exploded'));
  eq(oidc.finishes.length, 1);

  const me = await (await j.get('/api/me')).json();
  eq(me.user, null);
  eq(me.oidc, true);
  assertNoSecrets(me, '/api/me after failure');
});
