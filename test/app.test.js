import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';

const { equal: eq, ok, deepEqual: deq } = assert;
const SECRET = 'abs-token-secret';
const USERS = { host: { id: 'u-host', name: 'Host' }, friend: { id: 'u-friend', name: 'Friend' } };
const PASS = { host: 'host-pw', friend: 'friend-pw' };
const COVER = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const AUDIO = Uint8Array.from({ length: 10 }, (_, i) => i + 10);
const issued = [];
const calls = { cover: [], audio: [], bookPage: [] };
const BOOK = {
  id: 'b1', title: 'Book One', author: 'A. Author', duration: 300,
  tracks: [{ start: 0, duration: 100, ino: 'i0' }, { start: 100, duration: 200, ino: 'i1' }],
  chapters: [{ title: 'C1', start: 0, end: 100 }, { title: 'C2', start: 100, end: 300 }],
};
const clean = (v) => ok(!JSON.stringify(v).includes(SECRET));
const missing = (status) => ok(status === 404 || status === 410);

const abs = {
  async login(username, password) {
    if (PASS[username] !== password) throw Object.assign(new Error('invalid credentials'), { status: 401 });
    const token = { id: `tok-${issued.length + 1}`, secret: SECRET };
    issued.push(token);
    return { user: USERS[username], token };
  },
  async books() { return [structuredClone(BOOK)]; },
  async bookPage(token, cursor) {
    calls.bookPage.push({ token, cursor });
    if (cursor === 'c1') {
      return {
        books: [{ id: 'b2', title: 'Book Two', author: 'B. Author', duration: 120 }],
        nextCursor: 'c2'
      };
    }
    if (cursor === 'c2') return { books: [], nextCursor: null };
    throw Object.assign(new Error('invalid cursor'), { status: 400 });
  },
  async book(_token, id) { return structuredClone(id === 'b1' ? BOOK : null); },
  async cover(token, bookId) {
    calls.cover.push({ token, bookId });
    return new Response(COVER, { status: 200, headers: { 'content-type': 'image/jpeg' } });
  },
  async audio(token, bookId, ino, range) {
    calls.audio.push({ token, bookId, ino, range });
    return new Response(AUDIO, { status: 206, headers: {
      'content-type': 'audio/mpeg', 'content-range': 'bytes 10-19/256',
      'content-length': '10', 'accept-ranges': 'bytes' } });
  },
};

function jar(base) {
  const cookies = new Map();
  async function req(path, method = 'GET', body, extra, signal) {
    const headers = new Headers(extra);
    if (cookies.size) headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    if (method === 'POST') {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(body ?? {});
    }
    const res = await fetch(base + path, { method, headers, body, signal });
    for (const raw of res.headers.getSetCookie()) {
      const [pair] = raw.split(';');
      const i = pair.indexOf('=');
      if (i < 1) continue;
      const k = pair.slice(0, i), v = pair.slice(i + 1);
      if (!v || /max-age\s*=\s*0/i.test(raw)) cookies.delete(k); else cookies.set(k, v);
    }
    return res;
  }
  return { get: (p, h, s) => req(p, 'GET', undefined, h, s), post: (p, b, h) => req(p, 'POST', b, h) };
}

async function setup(t) {
  const db = new DatabaseSync(':memory:');
  const app = createApp({ abs, db, secure: false });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { app.locals.closeSessions(); await app.locals.rooms.close(); await new Promise((r) => server.close(r)); db.close(); });
  return { host: jar(base), friend: jar(base), anon: jar(base) };}

async function login(j, name) {
  const r = await j.post('/api/login', { username: name, password: PASS[name] });
  eq(r.status, 200);
  const b = await r.json();
  eq(b.user.id, USERS[name].id); eq(b.user.name, USERS[name].name); clean(b);
  return b.user;
}

async function createRoom(j, payload) {
  const r = await j.post('/api/rooms', payload);
  ok(r.ok);
  const { roomId } = await r.json();
  eq(typeof roomId, 'string');
  return roomId;
}

async function room(j, id) {
  const r = await j.get(`/api/rooms/${id}`);
  ok(r.ok);
  return r.json();
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function sseClient(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let ended = false;
  async function nextBlock(ms = 2000) {
    const deadline = Date.now() + ms;
    for (;;) {
      const idx = buffer.indexOf('\n\n');
      if (idx !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        return { block, done: false };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('SSE read timed out');
      const { value, done } = await withTimeout(reader.read(), remaining, 'SSE read');
      if (done) {
        ended = true;
        return { block: null, done: true };
      }
      buffer += decoder.decode(value, { stream: true });
    }
  }
  async function close() {
    if (ended) return;
    try { await withTimeout(reader.cancel(), 2000, 'SSE cancel'); } catch { /* ignore */ }
    ended = true;
  }
  return { nextBlock, close, get ended() { return ended; } };
}

test('auth boundaries and session lifecycle', async (t) => {
  const { host, friend, anon } = await setup(t);
  let r = await anon.get('/api/me');
  eq(r.status, 200);
  let me = await r.json();
  eq(me.user, null); deq(me.history, []);
  eq((await anon.get('/api/books')).status, 401);
  eq((await anon.post('/api/rooms', { bookId: 'b1' })).status, 401);
  eq((await anon.post('/api/login', { username: 'host', password: 'x' })).status, 401);
  const hu = await login(host, 'host'), fu = await login(friend, 'friend');
  ok(hu.id !== fu.id);
  me = await (await host.get('/api/me')).json();
  eq(me.user.id, hu.id); eq(me.user.name, hu.name); deq(me.history, []);
  r = await host.get('/api/books'); eq(r.status, 200);
  const bs = (await r.json()).books;
  eq(bs.length, 1); eq(bs[0].id, 'b1'); eq(bs[0].title, 'Book One'); clean(bs);
  r = await host.post('/api/logout', {}); ok(r.ok);
  ok('user' in await r.json());
  eq((await (await host.get('/api/me')).json()).user, null);
  eq((await host.get('/api/books')).status, 401);
});

test('membership, guest name, defaults, and opt-in control', async (t) => {
  const { host, friend, anon } = await setup(t);
  await login(host, 'host'); await login(friend, 'friend');
  const id = await createRoom(host, { bookId: 'b1' });
  let s = await room(host, id);
  eq(s.title, 'Book One'); eq(s.author, 'A. Author'); eq(s.duration, 300);
  eq(s.position, 0); eq(s.playing, false); eq(s.rate, 1);
  eq(s.guestControl, false); eq(s.isOwner, true); eq(s.canControl, true); eq(s.name, 'Host');
  ok(typeof s.serverTime === 'number' && Number.isFinite(s.serverTime));
  eq(s.listeners.length, 1);
  ok(typeof s.listeners[0].id === 'string' && s.listeners[0].id.length > 0);
  deq({ ...s.listeners[0], id: 'id' }, {
    id: 'id', name: 'Host', owner: true, self: true, canControl: true
  });
  deq(s.tracks, BOOK.tracks.map(({ start, duration }) => ({ start, duration })));
  deq(s.chapters, BOOK.chapters);
  clean(s);
  const gs = await room(anon, id);
  ok(typeof gs.name === 'string' && gs.name.trim().length > 0); ok(gs.name !== 'Host');
  eq(gs.isOwner, false); eq(gs.canControl, false); eq(gs.guestControl, false);
  ok(gs.listeners.some((l) => l.name === gs.name && l.owner === false &&
    l.self === true && l.canControl === false));
  const fs = await room(friend, id);
  eq(fs.name, 'Friend'); eq(fs.isOwner, false); eq(fs.canControl, false);
  ok(fs.listeners.some((l) => l.name === 'Friend' && l.owner === false &&
    l.self === true && l.canControl === false));
  s = await room(host, id);
  eq(s.listeners.length, 3);
  ok(s.listeners.some((l) => l.name === 'Friend' && l.owner === false &&
    l.self === false && l.canControl === false));
  ok(s.listeners.some((l) => l.name === gs.name && l.owner === false &&
    l.self === false && l.canControl === false));
  eq((await friend.post(`/api/rooms/${id}/end`, {})).status, 403);
  eq((await friend.post(`/api/rooms/${id}`, { playing: true, position: 20, rate: 1.5 })).status, 403);
  let r = await host.post(`/api/rooms/${id}`, { guestControl: true });
  ok(r.ok); eq((await r.json()).guestControl, true);
  eq((await room(friend, id)).canControl, true);
  r = await friend.post(`/api/rooms/${id}`, { playing: true, position: 42.5, rate: 1.5 }); ok(r.ok);
  s = await room(host, id);
  eq(s.playing, true); eq(s.rate, 1.5); eq(s.guestControl, true);
  ok(s.position >= 42.5 && s.position <= 45.5, `playing position ${s.position}`);
  const playingPosition = s.position;
  r = await friend.post(`/api/rooms/${id}`, { playing: false }); ok(r.ok);
  const paused = await r.json();
  eq(paused.playing, false);
  ok(paused.position >= playingPosition && paused.position <= 45.5, `paused position ${paused.position}`);
  const pausedPosition = paused.position;
  s = await room(host, id);
  eq(s.playing, false); eq(s.rate, 1.5); eq(s.position, pausedPosition);
  s = await room(host, id);
  eq(s.position, pausedPosition);
});

test('cover and Range audio proxy without leaking secrets', async (t) => {
  const { host, friend } = await setup(t);
  await login(host, 'host'); await login(friend, 'friend');
  const id = await createRoom(host, { bookId: 'b1' });
  eq((await friend.get(`/api/rooms/${id}`)).status, 200);
  let r = await host.get(`/api/rooms/${id}/cover`);
  eq(r.status, 200); eq(r.headers.get('content-type'), 'image/jpeg');
  deq([...new Uint8Array(await r.arrayBuffer())], [...COVER]); clean([...r.headers]);
  eq(calls.cover.at(-1).bookId, 'b1'); ok(issued.includes(calls.cover.at(-1).token));
  r = await friend.get(`/api/rooms/${id}/audio/1`, { Range: 'bytes=10-19' });
  eq(r.status, 206); eq(r.headers.get('content-range'), 'bytes 10-19/256');
  eq(r.headers.get('content-length'), '10'); eq(r.headers.get('accept-ranges'), 'bytes');
  deq([...new Uint8Array(await r.arrayBuffer())], [...AUDIO]); clean([...r.headers]);
  const call = calls.audio.at(-1); eq(call.bookId, 'b1');
  eq(call.ino, 'i1'); eq(call.range, 'bytes=10-19'); ok(issued.includes(call.token));
  clean(await room(host, id));
});

test('paged books require auth and pass cursor through', async (t) => {
  const { host, anon } = await setup(t);
  eq((await anon.get('/api/books?cursor=c1')).status, 401);
  eq(calls.bookPage.length, 0);
  await login(host, 'host');
  let r = await host.get('/api/books?cursor=c1');
  eq(r.status, 200);
  let page = await r.json();
  deq(page, {
    books: [{ id: 'b2', title: 'Book Two', author: 'B. Author', duration: 120 }],
    nextCursor: 'c2'
  });
  clean(page);
  const call = calls.bookPage.at(-1);
  eq(call.cursor, 'c1');
  ok(issued.includes(call.token));
  r = await host.get('/api/books?cursor=c2');
  eq(r.status, 200);
  deq(await r.json(), { books: [], nextCursor: null });
  r = await host.get('/api/books');
  eq(r.status, 200);
  deq((await r.json()).books.map((b) => b.id), ['b1']);
  eq((await host.get('/api/books?cursor=bad')).status, 400);
});

test('ending records history and resume invalidates old link', async (t) => {
  const { host, friend } = await setup(t);
  await login(host, 'host'); await login(friend, 'friend');
  const oldId = await createRoom(host, { bookId: 'b1' });
  eq((await friend.get(`/api/rooms/${oldId}`)).status, 200);
  ok((await host.post(`/api/rooms/${oldId}`, { position: 75 })).ok);
  ok((await host.post(`/api/rooms/${oldId}/end`, {})).ok);
  const me = await (await host.get('/api/me')).json();
  clean(me); eq(me.history.length, 1);
  const h = me.history[0]; eq(h.title, 'Book One'); eq(h.author, 'A. Author'); eq(h.duration, 300);
  eq(h.position, 75); eq(h.bookId, 'b1'); eq(typeof h.id, 'string'); ok('roomId' in h);
  missing((await host.get(`/api/rooms/${oldId}`)).status);
  missing((await friend.get(`/api/rooms/${oldId}`)).status);
  const newId = await createRoom(host, { historyId: h.id }); ok(newId !== oldId);
  const s = await room(host, newId);
  eq(s.title, 'Book One'); eq(s.author, 'A. Author'); eq(s.duration, 300);
  eq(s.position, 75); eq(s.isOwner, true);
  eq((await friend.get(`/api/rooms/${newId}`)).status, 200);
  missing((await host.get(`/api/rooms/${oldId}`)).status);
});

test('room event stream hints successful control and closes on end', async (t) => {
  const { host, friend } = await setup(t);
  await login(host, 'host'); await login(friend, 'friend');
  const id = await createRoom(host, { bookId: 'b1' });
  const ac = new AbortController();
  let sse;
  try {
    const r = await host.get(`/api/rooms/${id}/events`, undefined, ac.signal);
    eq(r.status, 200);
    eq(r.headers.get('content-type'), 'text/event-stream');
    const cacheControl = r.headers.get('cache-control') || '';
    ok(cacheControl.includes('no-store'));
    ok(cacheControl.includes('no-transform'));
    eq(r.headers.get('x-accel-buffering'), 'no');
    sse = sseClient(r);
    let ev = await sse.nextBlock(2000);
    eq(ev.done, false);
    eq(ev.block, ': connected');

    const presence = await room(friend, id);
    eq(presence.listeners.length, 1);
    eq(presence.listeners[0].name, 'Friend');
    eq(presence.listeners[0].self, true);

    const control = await host.post(`/api/rooms/${id}`, { playing: true, position: 12, rate: 1.25 });
    ok(control.ok);
    ev = await sse.nextBlock(2000);
    eq(ev.done, false);
    eq(ev.block, 'data: change');

    const ended = await host.post(`/api/rooms/${id}/end`, {});
    ok(ended.ok);
    ev = await sse.nextBlock(2000);
    eq(ev.done, false);
    eq(ev.block, 'data: change');
    ev = await sse.nextBlock(2000);
    eq(ev.done, true);
    ok(sse.ended);
  } finally {
    if (sse) await sse.close();
    ac.abort();
  }
});

test('individual listener control grants over HTTP', async (t) => {
  const { host, anon } = await setup(t);
  await login(host, 'host');
  const id = await createRoom(host, { bookId: 'b1' });
  let gs = await room(anon, id);
  eq(gs.isOwner, false); eq(gs.canControl, false);
  const guest = gs.listeners.find((l) => l.self);
  ok(guest);
  eq(guest.owner, false); eq(guest.canControl, false);
  eq(typeof guest.id, 'string'); ok(guest.id.length > 0);
  eq((await anon.post(`/api/rooms/${id}`, { playing: true })).status, 403);

  let r = await host.post(`/api/rooms/${id}`, { listenerControl: { id: guest.id, allowed: true } });
  ok(r.ok);
  let state = await r.json();
  ok(typeof state.serverTime === 'number' && Number.isFinite(state.serverTime));
  let entry = state.listeners.find((l) => l.id === guest.id);
  ok(entry); eq(entry.canControl, true);
  gs = await room(anon, id);
  eq(gs.canControl, true);
  entry = gs.listeners.find((l) => l.id === guest.id);
  ok(entry); eq(entry.canControl, true);
  r = await anon.post(`/api/rooms/${id}`, { playing: true });
  ok(r.ok);
  eq((await r.json()).playing, true);
  eq((await anon.post(`/api/rooms/${id}`, { guestControl: false })).status, 403);

  r = await host.post(`/api/rooms/${id}`, { listenerControl: { id: guest.id, allowed: false } });
  ok(r.ok);
  state = await r.json();
  entry = state.listeners.find((l) => l.id === guest.id);
  ok(entry); eq(entry.canControl, false);
  eq((await anon.post(`/api/rooms/${id}`, { playing: false })).status, 403);
});

test('room patches bind to the expected listener id header', async (t) => {
  const { host } = await setup(t);
  await login(host, 'host');
  const id = await createRoom(host, { bookId: 'b1' });
  let state = await room(host, id);
  const self = state.listeners.find((l) => l.self);
  ok(self);
  eq(typeof self.id, 'string'); ok(self.id.length > 0);

  let r = await host.post(
    `/api/rooms/${id}`,
    { playing: true },
    { 'X-LFG-Listener': 'wrong-listener-id' }
  );
  eq(r.status, 409);
  clean(await r.json());
  state = await room(host, id);
  eq(state.playing, false);

  r = await host.post(
    `/api/rooms/${id}`,
    { playing: true },
    { 'X-LFG-Listener': self.id }
  );
  ok(r.ok);
  state = await r.json();
  eq(state.playing, true);
  clean(state);

  r = await host.post(`/api/rooms/${id}`, { playing: false });
  ok(r.ok);
  state = await r.json();
  eq(state.playing, false);
});
