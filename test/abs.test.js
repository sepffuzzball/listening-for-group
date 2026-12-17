import test from 'node:test';
import assert from 'node:assert/strict';
import { createAbs } from '../server/abs.js';

function normalizeHeaders(headers = {}) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    out[key.toLowerCase()] = value;
  }
  return out;
}

function mountFetch(t, handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      url: String(url),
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

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const TOKEN = { accessToken: 'access-1', refreshToken: 'refresh-1' };

test('missing base URL allows creation and use fails with safe 503', async (t) => {
  mountFetch(t, () => {
    throw new Error('fetch should not be called');
  });
  const abs = createAbs('');
  for (const run of [
    () => abs.login('u', 'p'),
    () => abs.books(TOKEN),
    () => abs.book(TOKEN, 'b1'),
    () => abs.cover(TOKEN, 'b1'),
    () => abs.audio(TOKEN, 'b1', '1', 'bytes=0-'),
  ]) {
    await assert.rejects(run, (err) => {
      assert.equal(err.status, 503);
      assert.match(err.message, /not configured/i);
      return true;
    });
  }
  const nonHttp = createAbs('ftp://abs.example/base');
  await assert.rejects(() => nonHttp.login('u', 'p'), { status: 503 });
});

test('bookPage returns first catalog page with limit 20 and next cursor', async (t) => {
  const calls = mountFetch(t, (call) => {
    assert.equal(call.headers.authorization, 'Bearer example');
    if (call.url.endsWith('/api/libraries')) {
      return jsonResponse({
        libraries: [
          { id: 'lib-pod', mediaType: 'podcast' },
          { id: 'lib-books', mediaType: 'book' },
        ],
      });
    }
    if (call.url.endsWith('/api/libraries/lib-books/items?limit=20&page=0&minified=1&sort=media.metadata.title')) {
      return jsonResponse({
        results: [
          {
            id: 'b1',
            media: {
              duration: 120,
              metadata: { title: 'First Book', authors: [{ name: 'A. Author' }] },
            },
          },
          {
            id: 2,
            media: {
              duration: '45',
              metadata: { title: 'Second Book', authorName: 'B. Author' },
            },
          },
        ],
        total: 25,
      });
    }
    throw new Error(`unexpected request ${call.url}`);
  });

  const abs = createAbs('http://abs.local');
  const result = await abs.bookPage({ accessToken: 'example' }, 'start');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'http://abs.local/api/libraries');
  assert.match(calls[1].url, /[?&]limit=20(&|$)/);
  assert.deepEqual(result.books, [
    { id: 'b1', title: 'First Book', author: 'A. Author', duration: 120 },
    { id: '2', title: 'Second Book', author: 'B. Author', duration: 45 },
  ]);
  assert.equal(result.nextCursor, '0:0');
});

test('login posts credentials with token flag, preserves subpath, and reads modern tokens', async (t) => {
  const calls = mountFetch(t, (call) => {
    assert.equal(call.url, 'https://abs.example/audiobookshelf/login');
    assert.equal(call.init.method, 'POST');
    assert.equal(call.headers['content-type'], 'application/json');
    assert.equal(call.headers['x-return-tokens'], 'true');
    assert.equal(call.headers.authorization, undefined);
    assert.deepEqual(JSON.parse(call.init.body), { username: 'alice', password: 's3cret' });
    return jsonResponse({
      user: {
        id: 'u1',
        username: 'Alice',
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
      },
    });
  });

  const abs = createAbs('https://abs.example/audiobookshelf/');
  const result = await abs.login('alice', 's3cret');
  assert.equal(calls.length, 1);
  assert.deepEqual(result, {
    user: { id: 'u1', name: 'Alice' },
    token: { accessToken: 'new-access', refreshToken: 'new-refresh' },
  });
});

test('login falls back to legacy user.token and omits missing refresh token as null', async (t) => {
  mountFetch(t, () => jsonResponse({
    user: { id: 'u2', username: 'Bob', token: 'legacy-token' },
  }));
  const abs = createAbs('http://abs.local');
  const result = await abs.login('bob', 'pw');
  assert.deepEqual(result, {
    user: { id: 'u2', name: 'Bob' },
    token: { accessToken: 'legacy-token', refreshToken: null },
  });
});

test('login maps bad credentials to safe 401 without leaking upstream body', async (t) => {
  mountFetch(t, () => jsonResponse({ error: 'top secret upstream detail' }, 401));
  const abs = createAbs('http://abs.local');
  await assert.rejects(() => abs.login('bob', 'wrong'), (err) => {
    assert.equal(err.status, 401);
    assert.doesNotMatch(err.message, /top secret/);
    assert.doesNotMatch(err.message, /wrong/);
    return true;
  });
});

test('books filters book libraries, paginates with total, and maps metadata', async (t) => {
  const page0 = [];
  for (let i = 0; i < 200; i += 1) {
    page0.push({
      id: `b${i}`,
      media: {
        duration: 100 + i,
        metadata: i === 0
          ? { title: 'Book Zero', authorName: 'Author Zero' }
          : { title: `Book ${i}`, authors: [{ name: 'First' }, { name: 'Second' }] },
      },
    });
  }
  const calls = mountFetch(t, (call) => {
    assert.equal(call.headers.authorization, 'Bearer access-1');
    if (call.url.endsWith('/api/libraries')) {
      return jsonResponse({
        libraries: [
          { id: 'lib-pod', mediaType: 'podcast' },
          { id: 'lib-books', mediaType: 'book' },
        ],
      });
    }
    if (call.url.endsWith('/api/libraries/lib-books/items?limit=200&page=0')) {
      return jsonResponse({ results: page0, total: 201 });
    }
    if (call.url.endsWith('/api/libraries/lib-books/items?limit=200&page=1')) {
      return jsonResponse({
        results: [
          {
            id: 'b200',
            media: { duration: 42, metadata: { title: 'Last Book', authors: ['Solo'] } },
          },
        ],
        total: 201,
      });
    }
    throw new Error(`unexpected request ${call.url}`);
  });

  const abs = createAbs('http://abs.local/sub');
  const books = await abs.books(TOKEN);
  assert.equal(books.length, 201);
  assert.deepEqual(books[0], {
    id: 'b0',
    title: 'Book Zero',
    author: 'Author Zero',
    duration: 100,
  });
  assert.deepEqual(books[1], {
    id: 'b1',
    title: 'Book 1',
    author: 'First, Second',
    duration: 101,
  });
  assert.deepEqual(books[200], {
    id: 'b200',
    title: 'Last Book',
    author: 'Solo',
    duration: 42,
  });
  assert.equal(calls.every((call) => call.url.startsWith('http://abs.local/sub/')), true);
  assert.equal(calls.some((call) => call.url.includes('lib-pod')), false);
});

test('books stops when a repeated page makes no progress or total is reached', async (t) => {
  const repeated = Array.from({ length: 200 }, (_, i) => ({
    id: `r${i}`,
    media: { metadata: { title: `T${i}` } },
  }));
  let pageCalls = 0;
  mountFetch(t, (call) => {
    if (call.url.endsWith('/api/libraries')) {
      return jsonResponse({ libraries: [{ id: 'lib1', mediaType: 'book' }] });
    }
    if (call.url.includes('page=0')) {
      pageCalls += 1;
      return jsonResponse({ results: repeated, total: 500 });
    }
    if (call.url.includes('page=1')) {
      pageCalls += 1;
      return jsonResponse({ results: repeated, total: 500 });
    }
    throw new Error('should not request another page');
  });
  const abs = createAbs('http://abs.local');
  const books = await abs.books(TOKEN);
  assert.equal(pageCalls, 2);
  assert.equal(books.length, 200);
});

test('book reads ordered tracks, extracts contentUrl ino, accumulates starts, and validates chapters', async (t) => {
  const calls = mountFetch(t, (call) => {
    assert.equal(call.url, 'http://abs.local/api/items/book-1?expanded=1');
    assert.equal(call.headers.authorization, 'Bearer access-1');
    return jsonResponse({
      id: 'book-1',
      mediaType: 'book',
      media: {
        duration: 90,
        metadata: { title: 'Tracked', authors: [{ name: 'A. Writer' }] },
        tracks: [
          { ino: '10', duration: 30, contentUrl: 'https://evil.example/api/items/book-1/file/999' },
          { contentUrl: '/api/items/book-1/file/20?token=abc', duration: 25 },
          { excluded: true, ino: '30', duration: 99 },
          { ino: 'bad/../ino', duration: 10 },
          { ino: '40', duration: -5 },
          { ino: '50', duration: 35 },
        ],
        chapters: [
          { title: 'One', start: 0, end: 30 },
          { title: 'Two', start: 30, end: 55 },
          { title: 'Bad', start: 80, end: 70 },
          { title: 'Bad2', start: 'nope', end: 90 },
        ],
      },
    });
  });

  const abs = createAbs('http://abs.local');
  const book = await abs.book(TOKEN, 'book-1');
  assert.equal(calls.length, 1);
  assert.deepEqual(book, {
    id: 'book-1',
    title: 'Tracked',
    author: 'A. Writer',
    duration: 90,
    tracks: [
      { start: 0, duration: 30, ino: '10' },
      { start: 30, duration: 25, ino: '20' },
      { start: 55, duration: 35, ino: '50' },
    ],
    chapters: [
      { title: 'One', start: 0, end: 30 },
      { title: 'Two', start: 30, end: 55 },
    ],
  });
});

test('book falls back to active audioFiles sorted by index with cumulative starts', async (t) => {
  mountFetch(t, (call) => {
    assert.equal(call.url, 'http://abs.local/api/items/b2?expanded=1');
    return jsonResponse({
      id: 'b2',
      mediaType: 'book',
      media: {
        metadata: { title: 'Fallback', authorName: 'Auth' },
        tracks: [],
        audioFiles: [
          { index: 2, ino: 'c', duration: 10 },
          { index: 0, ino: 'a', duration: 20 },
          { index: 1, ino: 'b', duration: 30, excluded: true },
          { index: 3, ino: 'd', duration: 15 },
          { index: 4, ino: 'e', duration: 0 },
          { index: 5, duration: 12 },
          { index: 6, ino: '../x', duration: 12 },
          { index: 7, contentUrl: '/api/items/b2/file/f?x=1', duration: 5 },
        ],
        chapters: [],
      },
    });
  });
  const abs = createAbs('http://abs.local');
  const book = await abs.book(TOKEN, 'b2');
  assert.equal(book.duration, 50);
  assert.deepEqual(book.tracks, [
    { start: 0, duration: 20, ino: 'a' },
    { start: 20, duration: 10, ino: 'c' },
    { start: 30, duration: 15, ino: 'd' },
    { start: 45, duration: 5, ino: 'f' },
  ]);
  assert.deepEqual(book.chapters, []);
});

test('book rejects when no playable tracks exist even if duration is positive', async (t) => {
  mountFetch(t, (call) => {
    assert.equal(call.url, 'http://abs.local/api/items/empty?expanded=1');
    return jsonResponse({
      id: 'empty',
      mediaType: 'book',
      media: {
        duration: 3600,
        metadata: { title: 'Silent Book' },
        tracks: [
          { ino: '1', duration: 0 },
          { ino: '../bad', duration: 10 },
        ],
        audioFiles: [
          { index: 0, ino: '2', duration: 10, excluded: true },
          { index: 1, ino: '3', duration: 10, isInvalid: true },
        ],
        chapters: [],
      },
    });
  });
  const abs = createAbs('http://abs.local');
  await assert.rejects(() => abs.book(TOKEN, 'empty'), (err) => {
    assert.equal(err.status, 422);
    assert.match(err.message, /no playable audio tracks/i);
    return true;
  });
});

test('book uses computed track duration when upstream duration is zero and skips isInvalid audioFiles', async (t) => {
  mountFetch(t, () => jsonResponse({
    id: 'zero',
    mediaType: 'book',
    media: {
      duration: 0,
      metadata: { title: 'Zero Duration' },
      audioFiles: [
        { index: 0, ino: 'a', duration: 20 },
        { index: 1, ino: 'b', duration: 99, isInvalid: true },
        { index: 2, ino: 'c', duration: 30 },
      ],
    },
  }));
  const abs = createAbs('http://abs.local');
  const book = await abs.book(TOKEN, 'zero');
  assert.equal(book.duration, 50);
  assert.deepEqual(book.tracks, [
    { start: 0, duration: 20, ino: 'a' },
    { start: 20, duration: 30, ino: 'c' },
  ]);
});

test('book requires a book mediaType and rejects unsafe identifiers without fetching', async (t) => {
  const calls = mountFetch(t, (call) => {
    if (call.url.includes('/api/items/pod')) {
      return jsonResponse({
        id: 'pod',
        mediaType: 'podcast',
        media: { metadata: { title: 'Pod' } },
      });
    }
    throw new Error(`unexpected request ${call.url}`);
  });
  const abs = createAbs('http://abs.local');
  await assert.rejects(() => abs.book(TOKEN, 'pod'), (err) => {
    assert.equal(err.status, 400);
    assert.match(err.message, /not a book/i);
    return true;
  });
  for (const bad of ['..', '../x', 'a/b', '.', 'has space', '', '%2e%2e']) {
    await assert.rejects(() => abs.book(TOKEN, bad), { status: 400 });
  }
  assert.equal(calls.length, 1);
});

test('401 triggers one refresh, mutates token object, and retries with new bearer', async (t) => {
  let itemCalls = 0;
  let refreshCalls = 0;
  const token = { accessToken: 'old-access', refreshToken: 'old-refresh' };
  mountFetch(t, async (call) => {
    if (call.url.endsWith('/api/items/b1?expanded=1')) {
      itemCalls += 1;
      if (itemCalls === 1) {
        assert.equal(call.headers.authorization, 'Bearer old-access');
        return jsonResponse({ error: 'expired' }, 401);
      }
      assert.equal(call.headers.authorization, 'Bearer new-access');
      return jsonResponse({
        id: 'b1',
        mediaType: 'book',
        media: {
          duration: 10,
          metadata: { title: 'Book' },
          tracks: [{ ino: '1', duration: 10 }],
        },
      });
    }
    if (call.url.endsWith('/auth/refresh')) {
      refreshCalls += 1;
      assert.equal(call.init.method, 'POST');
      assert.equal(call.headers['x-refresh-token'], 'old-refresh');
      assert.equal(call.headers.authorization, undefined);
      return jsonResponse({
        user: { accessToken: 'new-access', refreshToken: 'new-refresh' },
      });
    }
    throw new Error(`unexpected request ${call.url}`);
  });

  const abs = createAbs('http://abs.local');
  const book = await abs.book(token, 'b1');
  assert.equal(book.title, 'Book');
  assert.equal(itemCalls, 2);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(token, { accessToken: 'new-access', refreshToken: 'new-refresh' });
});

test('concurrent 401s singleflight refresh per token', async (t) => {
  let refreshCalls = 0;
  const token = { accessToken: 'a1', refreshToken: 'r1' };
  const seenAuth = [];
  mountFetch(t, async (call) => {
    if (call.url.endsWith('/api/libraries')) {
      seenAuth.push(call.headers.authorization);
      if (call.headers.authorization === 'Bearer a1') {
        return jsonResponse({ error: 'expired' }, 401);
      }
      return jsonResponse({ libraries: [] });
    }
    if (call.url.endsWith('/auth/refresh')) {
      refreshCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return jsonResponse({ user: { accessToken: 'a2', refreshToken: 'r2' } });
    }
    throw new Error(`unexpected request ${call.url}`);
  });

  const abs = createAbs('http://abs.local');
  const [first, second] = await Promise.all([abs.books(token), abs.books(token)]);
  assert.deepEqual(first, []);
  assert.deepEqual(second, []);
  assert.equal(refreshCalls, 1);
  assert.equal(seenAuth.filter((value) => value === 'Bearer a1').length, 2);
  assert.equal(seenAuth.filter((value) => value === 'Bearer a2').length, 2);
  assert.deepEqual(token, { accessToken: 'a2', refreshToken: 'r2' });
});

test('refresh failure is safe and does not leak tokens or upstream body', async (t) => {
  const token = { accessToken: 'secret-old', refreshToken: 'secret-refresh' };
  mountFetch(t, (call) => {
    if (call.url.endsWith('/auth/refresh')) {
      return jsonResponse({ error: 'refresh-secret-body' }, 401);
    }
    return jsonResponse({ error: 'expired' }, 401);
  });
  const abs = createAbs('http://abs.local');
  await assert.rejects(() => abs.books(token), (err) => {
    assert.equal(err.status, 401);
    assert.doesNotMatch(err.message, /secret-old/);
    assert.doesNotMatch(err.message, /secret-refresh/);
    assert.doesNotMatch(err.message, /refresh-secret-body/);
    return true;
  });
  assert.equal(token.accessToken, 'secret-old');
});

test('cover returns the upstream Response and encodes book id', async (t) => {
  const upstream = new Response('fake-image', {
    status: 200,
    headers: { 'content-type': 'image/jpeg' },
  });
  const calls = mountFetch(t, (call) => {
    assert.equal(call.url, 'http://abs.local/abs/api/items/book_1/cover');
    assert.equal(call.init.method, undefined);
    assert.equal(call.init.redirect, 'manual');
    assert.equal(call.headers.authorization, 'Bearer access-1');
    return upstream;
  });
  const abs = createAbs('http://abs.local/abs');
  const response = await abs.cover(TOKEN, 'book_1');
  assert.equal(response, upstream);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
});

test('audio forwards Range, requests identity encoding, and returns the Response', async (t) => {
  const upstream = new Response('audio-bytes', {
    status: 206,
    headers: {
      'content-type': 'audio/mpeg',
      'content-range': 'bytes 10-19/256',
      'accept-ranges': 'bytes',
    },
  });
  const calls = mountFetch(t, (call) => {
    assert.equal(call.url, 'http://abs.local/sub/api/items/book-1/file/42');
    assert.equal(call.init.method, undefined);
    assert.equal(call.init.redirect, 'manual');
    assert.equal(call.headers.authorization, 'Bearer access-1');
    assert.equal(call.headers.range, 'bytes=10-19');
    assert.equal(call.headers['accept-encoding'], 'identity');
    return upstream;
  });
  const abs = createAbs('http://abs.local/sub/');
  const response = await abs.audio(TOKEN, 'book-1', 42, 'bytes=10-19');
  assert.equal(response, upstream);
  assert.equal(response.status, 206);
  assert.equal(calls.length, 1);

  mountFetch(t, (call) => {
    assert.equal(call.url, 'http://abs.local/sub/api/items/book-1/file/42');
    assert.equal(call.headers.range, undefined);
    assert.equal(call.headers['accept-encoding'], 'identity');
    return new Response('all', { status: 200 });
  });
  await abs.audio(TOKEN, 'book-1', '42', undefined);
});

test('audio validates identifiers and range before fetching', async (t) => {
  const calls = mountFetch(t, () => {
    throw new Error('fetch should not be called');
  });
  const abs = createAbs('http://abs.local');
  await assert.rejects(() => abs.audio(TOKEN, '../book', '1', 'bytes=0-'), { status: 400 });
  await assert.rejects(() => abs.audio(TOKEN, 'book', '../1', 'bytes=0-'), { status: 400 });
  await assert.rejects(() => abs.audio(TOKEN, 'book', '1', 'bytes=0-\r\nX: y'), { status: 400 });
  assert.equal(calls.length, 0);
});

test('redirects are rejected and never followed for streams or JSON', async (t) => {
  mountFetch(t, () => new Response(null, {
    status: 302,
    headers: { location: 'http://elsewhere.test/secret' },
  }));
  const abs = createAbs('http://abs.local');
  await assert.rejects(() => abs.cover(TOKEN, 'b1'), (err) => {
    assert.equal(err.status, 502);
    assert.match(err.message, /redirect/i);
    return true;
  });
  await assert.rejects(() => abs.books(TOKEN), (err) => {
    assert.equal(err.status, 502);
    assert.match(err.message, /redirect/i);
    return true;
  });
});

test('upstream JSON failures produce safe statuses and messages', async (t) => {
  let mode = '500';
  mountFetch(t, () => {
    if (mode === '500') return new Response('upstream-secret-stack', { status: 500 });
    if (mode === '404') return jsonResponse({ error: 'missing-secret' }, 404);
    if (mode === 'bad-json') return new Response('<html>not json</html>', { status: 200 });
    return jsonResponse({ libraries: [] });
  });
  const abs = createAbs('http://abs.local');
  await assert.rejects(() => abs.books(TOKEN), (err) => {
    assert.equal(err.status, 502);
    assert.doesNotMatch(err.message, /upstream-secret-stack/);
    assert.doesNotMatch(err.message, /secret/);
    return true;
  });
  mode = '404';
  await assert.rejects(() => abs.book(TOKEN, 'b1'), (err) => {
    assert.equal(err.status, 404);
    assert.doesNotMatch(err.message, /missing-secret/);
    return true;
  });
  mode = 'bad-json';
  await assert.rejects(() => abs.books(TOKEN), (err) => {
    assert.equal(err.status, 502);
    assert.doesNotMatch(err.message, /html/);
    return true;
  });
});

test('header and JSON body waits are time-bounded', async (t) => {
  mountFetch(t, () => new Promise(() => {}));
  const slowHeaders = createAbs('http://abs.local', { timeoutMs: 25 });
  await assert.rejects(() => slowHeaders.login('u', 'p'), (err) => {
    assert.equal(err.status, 504);
    return true;
  });

  mountFetch(t, () => ({
    status: 200,
    ok: true,
    body: null,
    json: () => new Promise(() => {}),
  }));
  const slowBody = createAbs('http://abs.local', { timeoutMs: 25 });
  await assert.rejects(() => slowBody.books(TOKEN), (err) => {
    assert.equal(err.status, 504);
    return true;
  });
});
