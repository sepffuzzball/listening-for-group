import express from 'express';
import { randomBytes, randomInt } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Rooms } from './rooms.js';

const DIST_DIR = fileURLToPath(new URL('../dist', import.meta.url));

const ADJECTIVES = [
  'Brave', 'Calm', 'Clever', 'Curious', 'Daring', 'Eager', 'Gentle', 'Glad',
  'Happy', 'Honest', 'Jolly', 'Kind', 'Lively', 'Lucky', 'Mellow', 'Mighty',
  'Nimble', 'Noble', 'Patient', 'Playful', 'Proud', 'Quiet', 'Rapid', 'Ready',
  'Serene', 'Sharp', 'Silent', 'Silly', 'Smooth', 'Snappy', 'Soft', 'Steady',
  'Sunny', 'Swift', 'Tender', 'Tidy', 'Trusty', 'Upbeat', 'Vivid', 'Warm',
  'Witty', 'Bold', 'Bright', 'Breezy', 'Cosmic', 'Dusty', 'Frosty', 'Golden',
  'Humble', 'Lunar', 'Misty', 'Noble', 'Olive', 'Pebble', 'Royal', 'Silver',
  'Snowy', 'Solar', 'Starry', 'Stormy', 'Velvet', 'Wild', 'Wise', 'Zesty'
];

const ANIMALS = [
  'Alpaca', 'Badger', 'Beaver', 'Bison', 'Bobcat', 'Camel', 'Cheetah', 'Cobra',
  'Condor', 'Cougar', 'Crane', 'Cricket', 'Dolphin', 'Donkey', 'Eagle', 'Falcon',
  'Ferret', 'Finch', 'Flamingo', 'Fox', 'Gecko', 'Giraffe', 'Goose', 'Gopher',
  'Heron', 'Hippo', 'Hornet', 'Ibis', 'Iguana', 'Jackal', 'Jaguar', 'Kestrel',
  'Koala', 'Lemur', 'Leopard', 'Llama', 'Lynx', 'Magpie', 'Marten', 'Meerkat',
  'Moose', 'Narwhal', 'Newt', 'Ocelot', 'Orca', 'Osprey', 'Otter', 'Panda',
  'Panther', 'Parrot', 'Pelican', 'Penguin', 'Puffin', 'Quail', 'Rabbit', 'Raccoon',
  'Raven', 'Robin', 'Salmon', 'Seal', 'Shark', 'Sloth', 'Sparrow', 'Stork',
  'Swan', 'Tiger', 'Toucan', 'Turtle', 'Walrus', 'Weasel', 'Whale', 'Wolf', 'Wombat'
];

const SESSION_COOKIE = 'sid';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_SWEEP_MS = 5 * 60 * 1000;
const LOGIN_LIMIT = 10;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_GUEST_SESSIONS = 10000;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/avif', 'image/webp', 'image/gif']);
const MAX_ROOM_STREAMS = 64;
const MAX_APP_STREAMS = 512;
const SSE_HEARTBEAT_MS = 20 * 1000;

let VERSION = process.env.npm_package_version || '0.0.0';
try {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (pkg && typeof pkg.version === 'string' && pkg.version) {
    VERSION = pkg.version;
  }
} catch {
  // package.json is optional at runtime
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizeUpstream(err) {
  if (err && Number.isInteger(err.status)) {
    if ((err.status >= 400 && err.status <= 499) || err.status === 503) {
      return err;
    }
  }
  return httpError(503, 'Upstream unavailable');
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidReturnTo(value) {
  if (typeof value !== 'string') return false;
  if (value === '/') return true;
  return /^\/room\/[A-Za-z0-9_-]+\/?$/.test(value);
}

const OIDC_FLOW_TTL_MS = 10 * 60 * 1000;

function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (!key || Object.prototype.hasOwnProperty.call(out, key)) continue;
    let value = part.slice(idx + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function makeGuestName() {
  const adjective = ADJECTIVES[randomInt(ADJECTIVES.length)];
  const animal = ANIMALS[randomInt(ANIMALS.length)];
  return `${adjective} ${animal}`;
}

function sanitizeUser(user) {
  if (!user || typeof user !== 'object') return null;
  return {
    id: user.id,
    name: typeof user.name === 'string' ? user.name : String(user.name ?? '')
  };
}

function sanitizeHistory(list) {
  if (!Array.isArray(list)) return [];
  return list.map((entry) => ({
    id: entry.id,
    title: entry.title,
    author: entry.author,
    position: entry.position,
    duration: entry.duration,
    roomId: entry.roomId === undefined ? null : entry.roomId,
    bookId: entry.bookId
  }));
}

function defaultErrorMessage(status) {
  switch (status) {
    case 400: return 'Bad request';
    case 401: return 'Unauthorized';
    case 403: return 'Forbidden';
    case 404: return 'Not found';
    case 409: return 'Conflict';
    case 413: return 'Payload too large';
    case 415: return 'Unsupported media type';
    case 429: return 'Too many requests';
    case 503: return 'Service unavailable';
    default: return 'Request failed';
  }
}

function filterContentType(value, kind) {
  const raw = typeof value === 'string' ? value.replace(/[\r\n]/g, '').trim() : '';
  const media = raw.split(';')[0].trim().toLowerCase();
  if (media === 'application/octet-stream') return 'application/octet-stream';
  if (kind === 'image' && IMAGE_TYPES.has(media)) return raw;
  if (kind === 'audio' && /^audio\/[a-z0-9.+-]+$/.test(media)) return raw || 'application/octet-stream';
  return 'application/octet-stream';
}

function toNodeStream(body) {
  if (body && typeof body.getReader === 'function') {
    return Readable.fromWeb(body);
  }
  if (body && typeof body.pipe === 'function') {
    return body;
  }
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    return Readable.from(body);
  }
  return null;
}

function cancelUpstreamBody(upstream) {
  try {
    const body = upstream && upstream.body;
    if (body && typeof body.cancel === 'function') {
      const result = body.cancel();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }
  } catch {
    // ignore cancellation errors
  }
}

function clearMediaHeaders(res) {
  res.removeHeader('Content-Length');
  res.removeHeader('Content-Range');
  res.removeHeader('Accept-Ranges');
  res.removeHeader('Content-Type');
}

async function proxyMedia(res, fetchUpstream, kind, signal) {
  let upstream;
  try {
    upstream = await fetchUpstream();
  } catch (err) {
    if (signal && signal.aborted) throw httpError(404, 'Room not found');
    throw normalizeUpstream(err);
  }
  if (signal && signal.aborted) {
    cancelUpstreamBody(upstream);
    throw httpError(404, 'Room not found');
  }
  if (!upstream || typeof upstream.status !== 'number' || !upstream.headers) {
    throw httpError(503, 'Upstream unavailable');
  }

  const status = upstream.status;

  if (status >= 500 || status < 200 || status >= 300) {
    cancelUpstreamBody(upstream);
    if (status >= 400 && status <= 499) {
      res.status(status);
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (contentRange) res.set('Content-Range', contentRange);
      if (acceptRanges) res.set('Accept-Ranges', acceptRanges);
      res.set('Content-Length', '0');
      res.end();
      return;
    }
    throw httpError(503, 'Upstream unavailable');
  }

  res.status(status);
  res.set('Content-Type', filterContentType(upstream.headers.get('content-type'), kind));
  for (const name of ['content-range', 'accept-ranges', 'content-length']) {
    const value = upstream.headers.get(name);
    if (value !== null && value !== undefined && value !== '') {
      res.set(name, value);
    }
  }

  if (!upstream.body) {
    res.end();
    return;
  }

  let stream;
  try {
    stream = toNodeStream(upstream.body);
  } catch {
    stream = null;
  }
  if (!stream) {
    throw httpError(503, 'Upstream unavailable');
  }

  if (signal && signal.aborted) {
    cancelUpstreamBody(upstream);
    clearMediaHeaders(res);
    throw httpError(404, 'Room not found');
  }

  try {
    if (signal) {
      await pipeline(stream, res, { signal });
    } else {
      await pipeline(stream, res);
    }
  } catch {
    if (signal && signal.aborted) {
      cancelUpstreamBody(upstream);
      if (!res.headersSent && !res.destroyed && !res.writableEnded) {
        clearMediaHeaders(res);
        throw httpError(404, 'Room not found');
      }
      if (!res.destroyed && !res.writableEnded) res.destroy();
      return;
    }
    if (!res.headersSent) {
      clearMediaHeaders(res);
      if (res.destroyed) return;
      throw httpError(503, 'Upstream unavailable');
    }
    if (!res.destroyed && !res.writableEnded) res.destroy();
  }
}

export function createApp({ abs, db, secure = false, oidc = null } = {}) {
  const app = express();
  app.disable('x-powered-by');

  const rooms = new Rooms(db);
  app.locals.rooms = rooms;

  const roomStreams = new WeakMap();
  let activeRoomStreams = 0;

  function writeClient(client, chunk) {
    const { res, room, entry } = client;
    if (client.closed || res.writableEnded || res.destroyed) {
      removeClient(room, entry, client);
      return false;
    }
    let okWrite;
    try {
      okWrite = res.write(chunk);
    } catch {
      removeClient(room, entry, client);
      return false;
    }
    if (!okWrite) {
      try { res.end(); } catch { /* ignore */ }
      removeClient(room, entry, client);
      return false;
    }
    return true;
  }

  function removeClient(room, entry, client) {
    if (client.closed) return;
    client.closed = true;
    if (client.counted) {
      client.counted = false;
      activeRoomStreams -= 1;
    }
    if (client.timer) {
      clearInterval(client.timer);
      client.timer = null;
    }
    client.res.removeListener('close', client.onClose);
    client.res.removeListener('error', client.onClose);
    client.req.removeListener('aborted', client.onClose);
    entry.clients.delete(client);
    if (entry.clients.size === 0) {
      const signal = room.mediaController?.signal;
      if (signal) signal.removeEventListener('abort', entry.onAbort);
      if (roomStreams.get(room) === entry) roomStreams.delete(room);
    }
  }

  function broadcastEntry(entry, payload) {
    for (const client of [...entry.clients]) {
      writeClient(client, payload);
    }
  }

  function broadcastRoomChange(room) {
    const entry = roomStreams.get(room);
    if (!entry) return;
    broadcastEntry(entry, 'data: change\n\n');
  }

  function ensureRoomEntry(room) {
    const existing = roomStreams.get(room);
    if (existing) return existing;
    const entry = { clients: new Set(), onAbort: null };
    entry.onAbort = () => {
      const signal = room.mediaController?.signal;
      if (signal) signal.removeEventListener('abort', entry.onAbort);
      broadcastEntry(entry, 'data: change\n\n');
      for (const client of [...entry.clients]) {
        const { res } = client;
        if (!client.closed && !res.writableEnded && !res.destroyed) {
          try { res.end(); } catch { /* ignore */ }
        }
        removeClient(room, entry, client);
      }
      if (entry.clients.size === 0 && roomStreams.get(room) === entry) {
        roomStreams.delete(room);
      }
    };
    roomStreams.set(room, entry);
    const signal = room.mediaController?.signal;
    if (signal) signal.addEventListener('abort', entry.onAbort, { once: true });
    return entry;
  }

  const sessions = new Map();
  const loginFailures = new Map();

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    sweepExpired(now);
  }, SESSION_SWEEP_MS);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  function sweepExpired(now = Date.now()) {
    for (const [sid, session] of sessions) {
      if (session.expiresAt <= now) {
        sessions.delete(sid);
      } else if (session.oidcFlow && session.oidcFlow.expiresAt <= now) {
        delete session.oidcFlow;
      }
    }
    for (const [key, rec] of loginFailures) {
      if (rec.resetAt <= now) loginFailures.delete(key);
    }
  }

  function guestSessionCount() {
    let count = 0;
    for (const session of sessions.values()) {
      if (!session.user) count += 1;
    }
    return count;
  }

  app.locals.closeSessions = () => {
    clearInterval(sweepTimer);
    sessions.clear();
    loginFailures.clear();
  };

  function setSessionCookie(res, sid) {
    const parts = [
      `${SESSION_COOKIE}=${sid}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
    ];
    if (secure) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  function createSession(user = null, token = null) {
    const safeUser = user ? sanitizeUser(user) : null;
    if (!safeUser && guestSessionCount() >= MAX_GUEST_SESSIONS) {
      sweepExpired(Date.now());
      if (guestSessionCount() >= MAX_GUEST_SESSIONS) {
        throw httpError(503, 'Too many guest sessions');
      }
    }
    let sid;
    do {
      sid = randomBytes(32).toString('base64url');
    } while (sessions.has(sid));
    const session = {
      sid,
      guestName: makeGuestName(),
      user: safeUser,
      token: token ?? null,
      expiresAt: Date.now() + SESSION_TTL_MS
    };
    sessions.set(sid, session);
    return session;
  }

  function getCookieSid(req) {
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies[SESSION_COOKIE];
    return typeof sid === 'string' && sid ? sid : null;
  }

  function getSession(req, res) {
    const sid = getCookieSid(req);
    if (sid) {
      const session = sessions.get(sid);
      if (session && session.expiresAt > Date.now()) {
        return session;
      }
      if (session) sessions.delete(sid);
    }
    const session = createSession(null, null);
    setSessionCookie(res, session.sid);
    return session;
  }

  function rotateSession(req, res, user = null, token = null) {
    const oldSid = getCookieSid(req);
    if (oldSid) sessions.delete(oldSid);
    const session = createSession(user, token);
    setSessionCookie(res, session.sid);
    return session;
  }

  function toVisitor(session) {
    return {
      sid: session.sid,
      name: session.user ? session.user.name : session.guestName,
      user: session.user ? { id: session.user.id, name: session.user.name } : null
    };
  }

  function requireAuth(req, res, next) {
    const session = getSession(req, res);
    if (!session.user || session.token === null || session.token === undefined) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    req.session = session;
    req.user = session.user;
    req.token = session.token;
    next();
  }

  function getRoom(roomId) {
    const room = rooms.get(roomId);
    if (!room) throw httpError(404, 'Room not found');
    return room;
  }

  function checkLoginLimit(ip) {
    const rec = loginFailures.get(ip);
    if (!rec) return false;
    if (rec.resetAt <= Date.now()) {
      loginFailures.delete(ip);
      return false;
    }
    return rec.count >= LOGIN_LIMIT;
  }

  function recordLoginFailure(ip) {
    const now = Date.now();
    const rec = loginFailures.get(ip);
    if (!rec || rec.resetAt <= now) {
      loginFailures.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    } else {
      rec.count += 1;
    }
  }

  function clearLoginFailures(ip) {
    loginFailures.delete(ip);
  }

  function isCrossSite(req) {
    const site = req.get('sec-fetch-site');
    if (site) {
      const normalized = site.trim().toLowerCase();
      if (normalized === 'cross-site') return true;
    }
    const origin = req.get('origin');
    if (origin) {
      if (origin === 'null') return true;
      try {
        const parsed = new URL(origin);
        const host = req.get('host');
        if (!host || parsed.host.toLowerCase() !== host.toLowerCase()) return true;
      } catch {
        return true;
      }
    }
    return false;
  }

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    );
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.use('/api', (req, res, next) => {
    if (req.method !== 'POST') return next();
    if (isCrossSite(req)) {
      return res.status(403).json({ error: 'Cross-site request blocked' });
    }
    const rawType = req.headers['content-type'] || '';
    const mediaType = String(rawType).split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
    next();
  });

  app.use('/api', express.json({ limit: '16kb', type: 'application/json' }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, version: process.env.APP_VERSION || VERSION });
  });

  app.get('/api/me', (req, res) => {
    const session = getSession(req, res);
    const user = session.user ? sanitizeUser(session.user) : null;
    let history = [];
    if (user) {
      history = sanitizeHistory(rooms.history(user));
    }
    res.json({ user, history, oidc: Boolean(oidc) });
  });

  app.post('/api/login', async (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    if (checkLoginLimit(ip)) {
      res.set('Retry-After', String(Math.ceil(LOGIN_WINDOW_MS / 1000)));
      throw httpError(429, 'Too many login attempts');
    }
    const body = isPlainObject(req.body) ? req.body : {};
    if (
      typeof body.username !== 'string' || !body.username ||
      typeof body.password !== 'string' || !body.password
    ) {
      throw httpError(400, 'Username and password are required');
    }
    let result;
    try {
      result = await abs.login(body.username, body.password);
    } catch (err) {
      recordLoginFailure(ip);
      throw normalizeUpstream(err);
    }
    const user = result && sanitizeUser(result.user);
    const token = result ? result.token : null;
    if (!user || user.id === undefined || user.id === null || token === null || token === undefined) {
      recordLoginFailure(ip);
      throw httpError(503, 'Upstream unavailable');
    }
    clearLoginFailures(ip);
    rotateSession(req, res, user, token);
    res.json({ user });
  });

  app.post('/api/logout', (req, res) => {
    rotateSession(req, res, null, null);
    res.json({ user: null });
  });

  app.post('/api/oidc/start', async (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    if (checkLoginLimit(ip)) {
      res.set('Retry-After', String(Math.ceil(LOGIN_WINDOW_MS / 1000)));
      throw httpError(429, 'Too many login attempts');
    }
    const body = isPlainObject(req.body) ? req.body : {};
    const returnTo = body.returnTo;
    if (!isValidReturnTo(returnTo)) {
      throw httpError(400, 'Invalid returnTo');
    }
    if (!oidc) throw httpError(404, 'Not found');
    const session = getSession(req, res);
    let flow;
    try {
      flow = await oidc.start();
    } catch {
      recordLoginFailure(ip);
      throw httpError(503, 'Sign-in unavailable');
    }
    if (
      !flow || typeof flow !== 'object' ||
      typeof flow.url !== 'string' || !flow.url ||
      typeof flow.state !== 'string' || !flow.state
    ) {
      recordLoginFailure(ip);
      throw httpError(503, 'Sign-in unavailable');
    }
    session.oidcFlow = {
      flow,
      returnTo,
      expiresAt: Date.now() + OIDC_FLOW_TTL_MS
    };
    res.json({ url: flow.url });
  });

  app.get('/api/oidc/callback', async (req, res) => {
    if (!oidc) throw httpError(404, 'Not found');
    const session = getSession(req, res);
    const pending = session.oidcFlow;
    delete session.oidcFlow;
    const returnTo = pending && isValidReturnTo(pending.returnTo) ? pending.returnTo : '/';
    const fail = () => res.redirect(303, `${returnTo}?signin=failed`);
    try {
      if (!pending || typeof pending !== 'object') return fail();
      if (!Number.isFinite(pending.expiresAt) || pending.expiresAt <= Date.now()) return fail();
      const flow = pending.flow;
      if (!flow || typeof flow !== 'object') return fail();
      if (typeof flow.state !== 'string' || !flow.state) return fail();
      const code = req.query.code;
      const state = req.query.state;
      if (typeof code !== 'string' || !code || code.length > 8192) return fail();
      if (req.query.error !== undefined) return fail();
      if (typeof state !== 'string' || state !== flow.state) return fail();
      const result = await oidc.finish(flow, code);
      const user = result && sanitizeUser(result.user);
      const token = result ? result.token : null;
      if (!user || user.id === undefined || user.id === null || token === null || token === undefined) {
        return fail();
      }
      const currentSid = getCookieSid(req);
      if (!currentSid || currentSid !== session.sid || sessions.get(currentSid) !== session) {
        return fail();
      }
      rotateSession(req, res, user, token);
      res.redirect(303, returnTo);
    } catch {
      fail();
    }
  });

  app.get('/api/books', requireAuth, async (req, res) => {
    if (req.query.cursor !== undefined) {
      let result;
      try {
        result = await abs.bookPage(req.token, req.query.cursor);
      } catch (err) {
        throw normalizeUpstream(err);
      }
      if (!result || typeof result !== 'object' || !Array.isArray(result.books)) {
        throw httpError(503, 'Upstream unavailable');
      }
      res.json({
        books: result.books,
        nextCursor: result.nextCursor === undefined ? null : result.nextCursor
      });
      return;
    }
    let books;
    try {
      books = await abs.books(req.token);
    } catch (err) {
      throw normalizeUpstream(err);
    }
    if (!Array.isArray(books)) throw httpError(503, 'Upstream unavailable');
    res.json({ books });
  });

  app.get('/api/cover/:bookId', requireAuth, async (req, res) => {
    const bookId = req.params.bookId;
    await proxyMedia(res, () => abs.cover(req.token, bookId), 'image');
  });

  app.post('/api/rooms', requireAuth, async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const user = req.user;
    const token = req.token;
    let bookId = null;
    let historyId;

    const hasHistoryId = body.historyId !== undefined && body.historyId !== null && body.historyId !== '';
    const hasBookId = body.bookId !== undefined && body.bookId !== null && body.bookId !== '';

    if (hasHistoryId) {
      const entries = rooms.history(user);
      const match = Array.isArray(entries)
        ? entries.find((entry) => String(entry.id) === String(body.historyId))
        : null;
      if (!match) throw httpError(404, 'History entry not found');
      bookId = match.bookId;
      historyId = match.id;
    } else if (hasBookId) {
      if (typeof body.bookId !== 'string' && typeof body.bookId !== 'number') {
        throw httpError(400, 'bookId must be a string');
      }
      bookId = String(body.bookId);
    } else {
      throw httpError(400, 'bookId or historyId is required');
    }

    if (bookId === undefined || bookId === null || bookId === '') {
      throw httpError(404, 'Book not found');
    }

    let book;
    try {
      book = await abs.book(token, bookId);
    } catch (err) {
      throw normalizeUpstream(err);
    }
    if (!book || typeof book !== 'object') {
      throw httpError(503, 'Upstream unavailable');
    }

    const roomId = rooms.create(user, book, token, historyId);
    res.json({ roomId });
  });

  app.get('/api/rooms/:roomId/cover', async (req, res) => {
    const room = getRoom(req.params.roomId);
    if (!room.book || typeof room.book !== 'object') throw httpError(404, 'Room not found');
    const bookId = room.book.id;
    if (bookId === undefined || bookId === null) throw httpError(404, 'Room not found');
    await proxyMedia(res, () => abs.cover(room.token, bookId), 'image', room.mediaController?.signal);
  });

  app.get('/api/rooms/:roomId/audio/:zeroBasedIndex', async (req, res) => {
    const indexStr = req.params.zeroBasedIndex;
    if (!/^\d+$/.test(indexStr)) throw httpError(404, 'Track not found');
    const index = Number(indexStr);
    if (!Number.isSafeInteger(index)) throw httpError(404, 'Track not found');
    const room = getRoom(req.params.roomId);
    if (!room.book || typeof room.book !== 'object') throw httpError(404, 'Room not found');
    const tracks = Array.isArray(room.book.tracks) ? room.book.tracks : [];
    if (index < 0 || index >= tracks.length) throw httpError(404, 'Track not found');
    const track = tracks[index];
    if (!track || track.ino === undefined || track.ino === null) {
      throw httpError(404, 'Track not found');
    }
    const bookId = room.book.id;
    if (bookId === undefined || bookId === null) throw httpError(404, 'Room not found');
    const rawRange = req.headers.range;
    const range = typeof rawRange === 'string' && rawRange.trim() ? rawRange.trim() : undefined;
    await proxyMedia(res, () => abs.audio(room.token, bookId, track.ino, range), 'audio', room.mediaController?.signal);
  });

  app.get('/api/rooms/:roomId/events', (req, res) => {
    const room = getRoom(req.params.roomId);
    const existing = roomStreams.get(room);
    if (
      activeRoomStreams >= MAX_APP_STREAMS ||
      (existing && existing.clients.size >= MAX_ROOM_STREAMS)
    ) {
      res.status(204).end();
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    if (req.socket && typeof req.socket.setNoDelay === 'function') req.socket.setNoDelay(true);
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const entry = ensureRoomEntry(room);
    const client = {
      req,
      res,
      room,
      entry,
      timer: null,
      closed: false,
      counted: false,
      onClose: null,
    };
    client.onClose = () => removeClient(room, entry, client);
    entry.clients.add(client);
    activeRoomStreams += 1;
    client.counted = true;
    res.once('close', client.onClose);
    res.once('error', client.onClose);
    req.once('aborted', client.onClose);

    if (!writeClient(client, ': connected\n\n')) return;
    client.timer = setInterval(() => {
      writeClient(client, ': keepalive\n\n');
    }, SSE_HEARTBEAT_MS);
    if (typeof client.timer.unref === 'function') client.timer.unref();

    const signal = room.mediaController?.signal;
    if (signal && signal.aborted) entry.onAbort();
  });

  app.post('/api/rooms/:roomId/end', requireAuth, (req, res) => {
    const visitor = toVisitor(req.session);
    rooms.end(req.params.roomId, visitor);
    res.json({});
  });

  app.get('/api/rooms/:roomId', (req, res) => {
    const session = getSession(req, res);
    const visitor = toVisitor(session);
    const state = rooms.state(req.params.roomId, visitor);
    res.json(state);
  });

  app.post('/api/rooms/:roomId', (req, res) => {
    const session = getSession(req, res);
    const visitor = toVisitor(session);
    if (!isPlainObject(req.body)) throw httpError(400, 'Invalid patch');
    const expectedListenerId = req.get('X-LFG-Listener');
    const state = rooms.state(req.params.roomId, visitor, req.body, expectedListenerId);
    const room = rooms.get(req.params.roomId);
    broadcastRoomChange(room);
    res.json(state);
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(express.static(DIST_DIR, { index: 'index.html', fallthrough: true, redirect: false }));

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const indexFile = join(DIST_DIR, 'index.html');
    if (existsSync(indexFile)) {
      return res.sendFile(indexFile);
    }
    res.status(404).type('text/plain').send('Not found');
  });

  app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    let status = 500;
    let message;
    const rawStatus = err && err.status;
    if (Number.isInteger(rawStatus)) {
      if ((rawStatus >= 400 && rawStatus <= 499) || rawStatus === 503) {
        status = rawStatus;
      }
    }

    if (err && (err.type === 'entity.too.large' || status === 413)) {
      status = 413;
      message = 'Payload too large';
    } else if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && rawStatus === 400))) {
      status = 400;
      message = 'Invalid JSON';
    } else if (err && (err.type === 'charset.unsupported' || err.type === 'encoding.unsupported')) {
      status = 415;
      message = 'Unsupported media type';
    } else if (status === 500) {
      message = 'Internal server error';
    } else {
      const rawMessage = err && typeof err.message === 'string' ? err.message.trim() : '';
      message = rawMessage || defaultErrorMessage(status);
    }

    res.removeHeader('Content-Length');
    res.removeHeader('Content-Range');
    res.removeHeader('Accept-Ranges');
    res.status(status).json({ error: message });
  });

  return app;
}
