const DEFAULT_TIMEOUT_MS = 5000;
const PAGE_LIMIT = 200;
const MAX_PAGES = 500;
const SAFE_ID_RE = /^[A-Za-z0-9._~-]{1,200}$/;

function absError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizeBaseUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  url.search = '';
  url.hash = '';
  let base = url.toString();
  if (base.endsWith('/')) base = base.slice(0, -1);
  return base;
}

function normalizeIdentifier(value) {
  let str;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) return null;
    str = String(value);
  } else if (typeof value === 'string') {
    str = value;
  } else {
    return null;
  }
  if (!str || str.length > 200) return null;
  if (!SAFE_ID_RE.test(str)) return null;
  if (str === '.' || str === '..' || str.includes('..')) return null;
  return str;
}

function encodeIdentifier(value, label, status) {
  const id = normalizeIdentifier(value);
  if (!id) throw absError(status, `Invalid ${label}`);
  return encodeURIComponent(id);
}

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toNonNegativeNumber(value) {
  const n = toFiniteNumber(value);
  return n !== null && n >= 0 ? n : null;
}

function toPositiveNumber(value) {
  const n = toFiniteNumber(value);
  return n !== null && n > 0 ? n : null;
}

function extractInoFromContentUrl(contentUrl) {
  if (typeof contentUrl !== 'string') return null;
  let path = contentUrl.trim();
  if (!path) return null;
  const cut = path.search(/[?#]/);
  if (cut !== -1) path = path.slice(0, cut);
  const match = path.match(/\/file\/([^/]+)\/?$/);
  if (!match) return null;
  let raw = match[1];
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return normalizeIdentifier(raw);
}

function pickTrackIno(track) {
  const direct = normalizeIdentifier(track.ino);
  if (direct) return direct;
  return extractInoFromContentUrl(track.contentUrl);
}

function resolveAuthor(metadata) {
  if (!metadata || typeof metadata !== 'object') return '';
  if (typeof metadata.authorName === 'string' && metadata.authorName.trim()) {
    return metadata.authorName.trim();
  }
  const authors = metadata.authors;
  if (Array.isArray(authors)) {
    const names = [];
    for (const author of authors) {
      if (typeof author === 'string' && author.trim()) {
        names.push(author.trim());
      } else if (author && typeof author === 'object') {
        if (typeof author.name === 'string' && author.name.trim()) {
          names.push(author.name.trim());
        }
      }
    }
    if (names.length > 0) return names.join(', ');
  } else if (typeof authors === 'string' && authors.trim()) {
    return authors.trim();
  }
  return '';
}

function resolveTitle(metadata) {
  if (!metadata || typeof metadata !== 'object') return '';
  return typeof metadata.title === 'string' ? metadata.title : '';
}

function buildTracks(media) {
  const tracks = [];
  let cursor = 0;

  if (Array.isArray(media?.tracks) && media.tracks.length > 0) {
    for (const track of media.tracks) {
      if (!track || typeof track !== 'object') continue;
      if (track.excluded === true || track.missing === true) continue;
      const ino = pickTrackIno(track);
      const duration = toPositiveNumber(track.duration);
      if (!ino || duration === null) continue;
      tracks.push({ start: cursor, duration, ino });
      cursor += duration;
    }
    if (tracks.length > 0) return tracks;
  }

  const audioFiles = Array.isArray(media?.audioFiles) ? media.audioFiles : [];
  const candidates = [];
  audioFiles.forEach((file, order) => {
    if (!file || typeof file !== 'object') return;
    if (file.excluded === true || file.missing === true || file.isInvalid === true) return;
    let ino = normalizeIdentifier(file.ino);
    if (!ino) ino = extractInoFromContentUrl(file.contentUrl);
    const duration = toPositiveNumber(file.duration);
    if (!ino || duration === null) return;
    const rawIndex = typeof file.index === 'number' ? file.index : toFiniteNumber(file.index);
    const index = rawIndex !== null && Number.isFinite(rawIndex) ? rawIndex : order;
    candidates.push({ ino, duration, index, order });
  });
  candidates.sort((a, b) => a.index - b.index || a.order - b.order);
  for (const candidate of candidates) {
    tracks.push({ start: cursor, duration: candidate.duration, ino: candidate.ino });
    cursor += candidate.duration;
  }
  return tracks;
}

function buildChapters(rawChapters) {
  if (!Array.isArray(rawChapters)) return [];
  const chapters = [];
  for (const chapter of rawChapters) {
    if (!chapter || typeof chapter !== 'object') continue;
    const start = toNonNegativeNumber(chapter.start);
    const end = toNonNegativeNumber(chapter.end);
    if (start === null || end === null || end < start) continue;
    chapters.push({
      title: typeof chapter.title === 'string' ? chapter.title : '',
      start,
      end,
    });
  }
  return chapters;
}

function mapBookSummary(item) {
  if (!item || typeof item !== 'object') return null;
  let id;
  if (typeof item.id === 'string' && item.id) id = item.id;
  else if (typeof item.id === 'number' && Number.isFinite(item.id)) id = String(item.id);
  else return null;
  const media = item.media && typeof item.media === 'object' ? item.media : {};
  const metadata = media.metadata && typeof media.metadata === 'object' ? media.metadata : {};
  const duration = toNonNegativeNumber(media.duration);
  return {
    id,
    title: resolveTitle(metadata),
    author: resolveAuthor(metadata),
    duration: duration === null ? 0 : duration,
  };
}

function isOkResponse(res) {
  if (typeof res.ok === 'boolean') return res.ok;
  return res.status >= 200 && res.status < 300;
}

function upstreamError(status) {
  if (status === 401 || status === 403) {
    return absError(401, 'Audiobookshelf authentication failed');
  }
  if (status === 404) {
    return absError(404, 'Not found in Audiobookshelf');
  }
  return absError(502, 'Audiobookshelf request failed');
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

function getAccessToken(token) {
  if (typeof token === 'string') return token;
  if (token && typeof token === 'object') {
    if (typeof token.accessToken === 'string' && token.accessToken) return token.accessToken;
    if (typeof token.token === 'string' && token.token) return token.token;
  }
  return null;
}

export function createAbs(baseUrl, options = {}) {
  const rawBase = baseUrl === undefined ? process.env.ABS_URL : baseUrl;
  const base = normalizeBaseUrl(rawBase);
  const configuredTimeout = toFiniteNumber(options.timeoutMs);
  const timeoutMs = configuredTimeout !== null && configuredTimeout > 0
    ? configuredTimeout
    : DEFAULT_TIMEOUT_MS;

  const objectRefreshStates = new WeakMap();
  const stringRefreshStates = new Map();
  const stringResolvedTokens = new Map();

  function requireBase() {
    if (!base) throw absError(503, 'Audiobookshelf is not configured');
    return base;
  }

  function resolveToken(token) {
    if (typeof token === 'string') {
      return stringResolvedTokens.get(token) || token;
    }
    return getAccessToken(token);
  }

  async function timedFetch(url, init = {}) {
    const controller = new AbortController();
    let timer;
    const timeoutPromise = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(absError(504, 'Audiobookshelf request timed out'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    const cleanup = () => clearTimeout(timer);

    let res;
    try {
      res = await Promise.race([
        globalThis.fetch(url, { ...init, redirect: 'manual', signal: controller.signal }),
        timeoutPromise,
      ]);
    } catch (err) {
      cleanup();
      if (err && typeof err.status === 'number') throw err;
      if (controller.signal.aborted) {
        throw absError(504, 'Audiobookshelf request timed out');
      }
      throw absError(502, 'Audiobookshelf request failed');
    }

    if (!res || typeof res.status !== 'number') {
      cleanup();
      throw absError(502, 'Invalid response from Audiobookshelf');
    }
    if (res.status >= 300 && res.status < 400) {
      cleanup();
      cancelBody(res);
      throw absError(502, 'Audiobookshelf returned an unexpected redirect');
    }
    return { res, cleanup, controller, timeoutPromise };
  }

  async function readJson(ctx) {
    const { res, cleanup, controller, timeoutPromise } = ctx;
    try {
      if (!isOkResponse(res)) {
        cancelBody(res);
        throw upstreamError(res.status);
      }
      let body;
      try {
        body = await Promise.race([
          Promise.resolve().then(() => res.json()),
          timeoutPromise,
        ]);
      } catch (err) {
        if (err && typeof err.status === 'number') {
          if (err.status === 504) cancelBody(res);
          throw err;
        }
        if (controller.signal.aborted) {
          throw absError(504, 'Audiobookshelf request timed out');
        }
        throw absError(502, 'Invalid response from Audiobookshelf');
      }
      return body;
    } finally {
      cleanup();
    }
  }

  async function refreshSession(token, failedAccessToken) {
    if (token && typeof token === 'object') {
      const current = getAccessToken(token);
      if (current && current !== failedAccessToken) return;
      let state = objectRefreshStates.get(token);
      if (!state) {
        state = { inflight: null };
        objectRefreshStates.set(token, state);
      }
      if (state.inflight) return state.inflight;
      state.inflight = doRefresh(token, failedAccessToken).finally(() => {
        state.inflight = null;
      });
      return state.inflight;
    }

    if (typeof token !== 'string') {
      throw absError(401, 'Audiobookshelf session expired');
    }
    const resolved = stringResolvedTokens.get(token) || token;
    if (resolved !== failedAccessToken) return;
    let state = stringRefreshStates.get(token);
    if (!state) {
      state = { inflight: null };
      stringRefreshStates.set(token, state);
    }
    if (state.inflight) return state.inflight;
    state.inflight = doRefresh(token, failedAccessToken).finally(() => {
      state.inflight = null;
    });
    return state.inflight;
  }

  async function doRefresh(token, failedAccessToken) {
    const baseUrl = requireBase();
    let refreshToken = null;
    if (token && typeof token === 'object') {
      if (typeof token.refreshToken === 'string' && token.refreshToken) {
        refreshToken = token.refreshToken;
      }
    }
    if (!refreshToken) {
      throw absError(401, 'Audiobookshelf session expired');
    }

    const ctx = await timedFetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { 'x-refresh-token': refreshToken },
    });
    const body = await readJson(ctx);
    const user = body && typeof body === 'object' ? body.user : null;
    const accessToken = user && typeof user.accessToken === 'string' && user.accessToken
      ? user.accessToken
      : null;
    if (!accessToken) {
      throw absError(502, 'Invalid refresh response from Audiobookshelf');
    }

    if (token && typeof token === 'object') {
      const hadLegacyToken = Object.prototype.hasOwnProperty.call(token, 'token');
      token.accessToken = accessToken;
      if (hadLegacyToken) token.token = accessToken;
      if (typeof user.refreshToken === 'string' && user.refreshToken) {
        token.refreshToken = user.refreshToken;
      }
    } else if (typeof token === 'string') {
      stringResolvedTokens.set(token, accessToken);
      if (failedAccessToken && failedAccessToken !== token) {
        stringResolvedTokens.set(failedAccessToken, accessToken);
      }
    }
  }

  async function authenticatedFetch(token, path, init = {}) {
    const baseUrl = requireBase();
    const perform = async () => {
      const accessToken = resolveToken(token);
      if (!accessToken) throw absError(401, 'Not signed in to Audiobookshelf');
      const headers = { ...(init.headers || {}), authorization: `Bearer ${accessToken}` };
      const ctx = await timedFetch(`${baseUrl}${path}`, { ...init, headers });
      return { ctx, usedToken: accessToken };
    };

    let result = await perform();
    if (result.ctx.res.status === 401) {
      result.ctx.cleanup();
      cancelBody(result.ctx.res);
      await refreshSession(token, result.usedToken);
      result = await perform();
    }
    return result.ctx;
  }

  async function authenticatedJson(token, path) {
    const ctx = await authenticatedFetch(token, path);
    return readJson(ctx);
  }

  async function login(username, password) {
    const baseUrl = requireBase();
    const ctx = await timedFetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-return-tokens': 'true',
      },
      body: JSON.stringify({ username, password }),
    });
    let body;
    try {
      body = await readJson(ctx);
    } catch (err) {
      if (err && err.status === 401) {
        throw absError(401, 'Invalid Audiobookshelf credentials');
      }
      throw err;
    }

    const user = body && typeof body === 'object' ? body.user : null;
    if (!user || typeof user !== 'object') {
      throw absError(502, 'Invalid login response from Audiobookshelf');
    }
    let accessToken = null;
    if (typeof user.accessToken === 'string' && user.accessToken) accessToken = user.accessToken;
    else if (typeof user.token === 'string' && user.token) accessToken = user.token;
    if (!accessToken) {
      throw absError(502, 'Audiobookshelf login did not return a token');
    }
    let id;
    if (typeof user.id === 'string' && user.id) id = user.id;
    else if (typeof user.id === 'number' && Number.isFinite(user.id)) id = String(user.id);
    else throw absError(502, 'Audiobookshelf login did not return a user');
    const name = typeof user.username === 'string'
      ? user.username
      : (typeof user.name === 'string' ? user.name : '');
    const refreshToken = typeof user.refreshToken === 'string' && user.refreshToken
      ? user.refreshToken
      : null;

    return {
      user: { id, name },
      token: { accessToken, refreshToken },
    };
  }

  async function listLibraryBooks(token, libraryId) {
    const encodedLibraryId = encodeIdentifier(libraryId, 'library id', 502);
    const books = [];
    const seenIds = new Set();
    let page = 0;
    let pages = 0;
    let collected = 0;

    while (true) {
      const path = `/api/libraries/${encodedLibraryId}/items?limit=${PAGE_LIMIT}&page=${page}`;
      const payload = await authenticatedJson(token, path);
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) {
        throw absError(502, 'Invalid library items response from Audiobookshelf');
      }
      let total = null;
      if (payload.total !== undefined) {
        if (typeof payload.total !== 'number' || !Number.isFinite(payload.total) || payload.total < 0) {
          throw absError(502, 'Invalid library items response from Audiobookshelf');
        }
        total = payload.total;
      }

      const results = payload.results;
      let newCount = 0;
      for (const item of results) {
        const mapped = mapBookSummary(item);
        if (!mapped) continue;
        if (seenIds.has(mapped.id)) continue;
        seenIds.add(mapped.id);
        books.push(mapped);
        newCount += 1;
      }

      collected += results.length;
      pages += 1;
      if (results.length === 0) break;
      if (total !== null && collected >= total) break;
      if (results.length < PAGE_LIMIT) break;
      if (newCount === 0) break;
      if (pages >= MAX_PAGES) {
        throw absError(502, 'Audiobookshelf pagination exceeded limit');
      }
      page += 1;
    }
    return books;
  }

  async function books(token) {
    requireBase();
    const payload = await authenticatedJson(token, '/api/libraries');
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.libraries)) {
      throw absError(502, 'Invalid libraries response from Audiobookshelf');
    }
    const bookLibraries = payload.libraries.filter(
      (library) => library && typeof library === 'object' && library.mediaType === 'book'
    );
    const all = [];
    const seen = new Set();
    for (const library of bookLibraries) {
      const list = await listLibraryBooks(token, library.id);
      for (const book of list) {
        if (seen.has(book.id)) continue;
        seen.add(book.id);
        all.push(book);
      }
    }
    return all;
  }

  async function book(token, bookId) {
    requireBase();
    const encodedBookId = encodeIdentifier(bookId, 'book id', 400);
    const payload = await authenticatedJson(token, `/api/items/${encodedBookId}?expanded=1`);
    if (!payload || typeof payload !== 'object') {
      throw absError(502, 'Invalid item response from Audiobookshelf');
    }
    const media = payload.media;
    if (!media || typeof media !== 'object') {
      throw absError(502, 'Invalid item response from Audiobookshelf');
    }
    if (payload.mediaType !== 'book' && media.mediaType !== 'book') {
      throw absError(400, 'Audiobookshelf item is not a book');
    }

    const metadata = media.metadata && typeof media.metadata === 'object' ? media.metadata : {};
    const tracks = buildTracks(media);
    if (tracks.length === 0) {
      throw absError(422, 'This book has no playable audio tracks.');
    }
    const chapters = buildChapters(media.chapters);
    const mediaDuration = toNonNegativeNumber(media.duration);
    const computedDuration = tracks.reduce((sum, track) => sum + track.duration, 0);
    const duration = mediaDuration !== null && mediaDuration > 0 ? mediaDuration : computedDuration;

    let id;
    if (typeof payload.id === 'string' && payload.id) id = payload.id;
    else if (typeof payload.id === 'number' && Number.isFinite(payload.id)) id = String(payload.id);
    else id = String(bookId);

    return {
      id,
      title: resolveTitle(metadata),
      author: resolveAuthor(metadata),
      duration,
      tracks,
      chapters,
    };
  }

  async function cover(token, bookId) {
    requireBase();
    const encodedBookId = encodeIdentifier(bookId, 'book id', 400);
    const ctx = await authenticatedFetch(token, `/api/items/${encodedBookId}/cover`);
    ctx.cleanup();
    return ctx.res;
  }

  async function audio(token, bookId, ino, range) {
    requireBase();
    const encodedBookId = encodeIdentifier(bookId, 'book id', 400);
    const encodedIno = encodeIdentifier(ino, 'track ino', 400);
    const headers = { 'accept-encoding': 'identity' };
    if (range !== undefined && range !== null && range !== '') {
      if (typeof range !== 'string' || /[\r\n]/.test(range)) {
        throw absError(400, 'Invalid range');
      }
      const trimmed = range.trim();
      if (trimmed) headers.range = trimmed;
    }
    const ctx = await authenticatedFetch(
      token,
      `/api/items/${encodedBookId}/file/${encodedIno}`,
      { headers }
    );
    ctx.cleanup();
    return ctx.res;
  }

  return { login, books, book, cover, audio };
}
