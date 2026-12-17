import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createOidc } from '../server/oidc.js';

const LFG = 'https://lfg.example.org';
const ABS = 'https://abs.example.org';

function mountFetch(t, handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      url: String(url),
      parsed: new URL(String(url)),
      init,
      headers: normalizeHeaders(init.headers),
    };
    calls.push(call);
    return handler(call, calls);
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

function normalizeHeaders(headers = {}) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    out[key.toLowerCase()] = value;
  }
  return out;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function redirectResponse(location, setCookies = []) {
  const headers = new Headers();
  if (location !== undefined) headers.set('location', location);
  for (const cookie of setCookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

function authorizeUrl(state) {
  return `https://id.example.org/application/o/authorize/?client_id=abc&state=${encodeURIComponent(state)}`;
}

function startHandler(cookies = []) {
  return (call) => {
    const state = call.parsed.searchParams.get('state');
    return redirectResponse(authorizeUrl(state), cookies);
  };
}

async function startFlow(t, oidc = createOidc(LFG, ABS)) {
  const calls = mountFetch(t, (call) => startHandler([
    'authentik_session=abc%2Fdef%3D%3D; Path=/; HttpOnly; SameSite=Lax',
    'authentik_auth_method=oidc%20pkce; Path=/; Secure',
  ])(call));
  const flow = await oidc.start();
  return { flow, calls };
}

test('createOidc returns null only when LFG URL is missing or empty', () => {
  assert.equal(createOidc(undefined, ABS), null);
  assert.equal(createOidc(null, ABS), null);
  assert.equal(createOidc('', ABS), null);
  assert.equal(createOidc('   ', ABS), null);
  const oidc = createOidc(LFG, ABS);
  assert.equal(typeof oidc.start, 'function');
  assert.equal(typeof oidc.finish, 'function');
});

test('start builds PKCE request against ABS, validates redirect, and preserves cookies', async (t) => {
  const { flow, calls } = await startFlow(t);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.init.method, 'GET');
  assert.equal(call.init.redirect, 'manual');
  assert.equal(call.init.signal instanceof AbortSignal, true);
  assert.equal(call.url.startsWith(`${ABS}/auth/openid?`), true);
  const params = call.parsed.searchParams;
  assert.equal(params.get('response_type'), 'code');
  assert.equal(params.get('redirect_uri'), `${LFG}/api/oidc/callback`);
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('state'), flow.state);
  assert.match(flow.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(flow.verifier, /^[A-Za-z0-9_-]{64}$/);
  const expectedChallenge = createHash('sha256').update(flow.verifier).digest('base64url');
  assert.equal(params.get('code_challenge'), expectedChallenge);
  assert.equal(params.get('client_id'), null);
  assert.equal(flow.url, authorizeUrl(flow.state));
  assert.equal(
    flow.cookie,
    'authentik_session=abc%2Fdef%3D%3D; authentik_auth_method=oidc%20pkce'
  );
});

test('start preserves ABS subpath and uses LFG origin only', async (t) => {
  const oidc = createOidc('https://lfg.example.org/', 'https://books.example.org/audiobookshelf/');
  const { flow, calls } = await startFlow(t, oidc);
  assert.equal(
    calls[0].url.startsWith('https://books.example.org/audiobookshelf/auth/openid?'),
    true
  );
  assert.equal(calls[0].parsed.searchParams.get('redirect_uri'), `${LFG}/api/oidc/callback`);
  assert.equal(flow.url, authorizeUrl(flow.state));
});

test('start accepts loopback http for LFG, ABS, and provider', async (t) => {
  const oidc = createOidc('http://localhost:3000', 'http://127.0.0.1:13378/base/');
  mountFetch(t, (call) => {
    const state = call.parsed.searchParams.get('state');
    return redirectResponse(`http://localhost:9000/authorize?state=${encodeURIComponent(state)}`);
  });
  const flow = await oidc.start();
  assert.equal(flow.url, `http://localhost:9000/authorize?state=${encodeURIComponent(flow.state)}`);
});

test('start cancels upstream body', async (t) => {
  let canceled = false;
  const oidc = createOidc(LFG, ABS);
  mountFetch(t, (call) => {
    const state = call.parsed.searchParams.get('state');
    return {
      status: 302,
      headers: {
        get: (name) => (name.toLowerCase() === 'location' ? authorizeUrl(state) : null),
        getSetCookie: () => [],
      },
      body: {
        cancel: async () => {
          canceled = true;
        },
      },
    };
  });
  await oidc.start();
  assert.equal(canceled, true);
});

test('start rejects invalid redirects with safe 503', async (t) => {
  const oidc = createOidc(LFG, ABS);
  const cases = [
    (call) => redirectResponse('https://id.example.org/authorize?state=wrong'),
    (call) => redirectResponse(`https://id.example.org/authorize?state=${encodeURIComponent(call.parsed.searchParams.get('state'))}&state=dup`),
    () => redirectResponse('/relative?state=x'),
    (call) => redirectResponse(`http://id.example.org/authorize?state=${call.parsed.searchParams.get('state')}`),
    (call) => redirectResponse(`ftp://id.example.org/authorize?state=${call.parsed.searchParams.get('state')}`),
    (call) => redirectResponse(`https://user:pass@id.example.org/authorize?state=${call.parsed.searchParams.get('state')}`),
    () => redirectResponse(),
    (call) => jsonResponse({}, 200),
    () => new Response(null, { status: 400 }),
  ];

  for (const makeResponse of cases) {
    const calls = mountFetch(t, (call) => makeResponse(call));
    await assert.rejects(() => oidc.start(), (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.message, 'Sign-in unavailable');
      return true;
    });
    assert.equal(calls.length, 1);
  }

  mountFetch(t, () => {
    throw new Error('network secret http://abs.example.org');
  });
  await assert.rejects(() => oidc.start(), (err) => {
    assert.equal(err.status, 503);
    assert.equal(err.message, 'Sign-in unavailable');
    return true;
  });
});

test('finish exchanges code with ABS using state, verifier, and cookies only', async (t) => {
  const oidc = createOidc(LFG, 'https://books.example.org/audiobookshelf/');
  const flow = {
    url: 'https://id.example.org/authorize?state=st',
    state: 'state-value',
    verifier: 'verifier-value',
    cookie: 'authentik_session=s%2F1; authentik_auth_method=oidc',
  };
  const calls = mountFetch(t, () => jsonResponse({
    user: {
      id: 'u1',
      username: 'Alice',
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    },
  }));
  const result = await oidc.finish(flow, 'auth-code');
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(
    call.url.startsWith('https://books.example.org/audiobookshelf/auth/openid/callback?'),
    true
  );
  assert.equal(call.parsed.searchParams.get('code'), 'auth-code');
  assert.equal(call.parsed.searchParams.get('state'), 'state-value');
  assert.equal(call.parsed.searchParams.get('code_verifier'), 'verifier-value');
  assert.equal(call.init.method, 'GET');
  assert.equal(call.init.redirect, 'manual');
  assert.equal(call.init.signal instanceof AbortSignal, true);
  assert.equal(call.headers.accept, 'application/json');
  assert.equal(call.headers['x-return-tokens'], 'true');
  assert.equal(call.headers.cookie, 'authentik_session=s%2F1; authentik_auth_method=oidc');
  assert.equal(call.headers.authorization, undefined);
  assert.deepEqual(result, {
    user: { id: 'u1', name: 'Alice' },
    token: { accessToken: 'new-access', refreshToken: 'new-refresh' },
  });
});

test('finish omits Cookie header when flow has no cookie', async (t) => {
  const oidc = createOidc(LFG, ABS);
  const calls = mountFetch(t, () => jsonResponse({
    user: { id: 'u1', username: 'Alice', accessToken: 'a' },
  }));
  await oidc.finish({ state: 's', verifier: 'v' }, 'c');
  assert.equal(calls[0].headers.cookie, undefined);
});

test('finish rejects callback errors, redirects, bad JSON, and timeouts with safe 503', async (t) => {
  const oidc = createOidc(LFG, ABS);
  const flow = {
    url: 'https://id.example.org/authorize',
    state: 'state-secret',
    verifier: 'verifier-secret',
    cookie: 'authentik_session=cookie-secret',
  };

  const responses = [
    () => redirectResponse('https://abs.example.org/elsewhere'),
    () => jsonResponse({ error: 'invalid' }, 400),
    () => jsonResponse({}, 500),
    () => new Response('not json secret-body', { status: 200 }),
    () => jsonResponse({ user: { id: 'u1', username: 'Alice' } }),
    () => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), {
        name: 'TimeoutError',
      });
    },
  ];

  for (const makeResponse of responses) {
    mountFetch(t, () => makeResponse());
    await assert.rejects(() => oidc.finish(flow, 'code-secret'), (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.message, 'Sign-in unavailable');
      assert.equal(err.message.includes('secret'), false);
      return true;
    });
  }
});

test('invalid configuration rejects start and finish with 503', async (t) => {
  mountFetch(t, () => {
    throw new Error('fetch should not be called');
  });

  const invalidLfg = [
    'https://lfg.example.org/subpath',
    'https://user:pass@lfg.example.org',
    'https://lfg.example.org?x=1',
    'https://lfg.example.org#frag',
    'http://lfg.example.org',
    'ftp://lfg.example.org',
    '/relative',
  ];
  for (const lfg of invalidLfg) {
    const oidc = createOidc(lfg, ABS);
    await assert.rejects(() => oidc.start(), { status: 503 });
    await assert.rejects(() => oidc.finish({ state: 's', verifier: 'v' }, 'c'), { status: 503 });
  }

  const invalidAbs = [
    undefined,
    null,
    '',
    '/relative',
    'http://abs.example.org',
    'ftp://abs.example.org/base',
    'https://user:pass@abs.example.org',
    'https://abs.example.org?x=1',
    'https://abs.example.org#frag',
  ];
  for (const abs of invalidAbs) {
    const oidc = createOidc(LFG, abs);
    await assert.rejects(() => oidc.start(), { status: 503 });
    await assert.rejects(() => oidc.finish({ state: 's', verifier: 'v' }, 'c'), { status: 503 });
  }

  const valid = createOidc(LFG, ABS);
  await assert.rejects(() => valid.finish(null, 'c'), { status: 503 });
  await assert.rejects(() => valid.finish({ state: '', verifier: 'v' }, 'c'), { status: 503 });
  await assert.rejects(() => valid.finish({ state: 's', verifier: '' }, 'c'), { status: 503 });
  await assert.rejects(() => valid.finish({ state: 's', verifier: 'v' }, ''), { status: 503 });
});
