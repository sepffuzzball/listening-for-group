const FIRST_PAGE_LIMIT = 20;
const PAGE_LIMIT = 200;
const MAX_PAGES = 500;
const LIBRARY_CACHE_TTL_MS = 5 * 60 * 1000;
const SAFE_ID_RE = /^[A-Za-z0-9._~-]{1,200}$/;

function absError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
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

export function resolveAuthor(metadata) {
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

export function resolveTitle(metadata) {
  if (!metadata || typeof metadata !== 'object') return '';
  return typeof metadata.title === 'string' ? metadata.title : '';
}

export function mapBookSummary(item) {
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

function parseCursorSyntax(cursor) {
  if (typeof cursor !== 'string') throw absError(400, 'Invalid cursor');
  const match = /^([0-9]+):([0-9]+)$/.exec(cursor);
  if (!match) throw absError(400, 'Invalid cursor');
  const libraryIndex = Number(match[1]);
  const page = Number(match[2]);
  if (!Number.isSafeInteger(libraryIndex) || !Number.isSafeInteger(page)) {
    throw absError(400, 'Invalid cursor');
  }
  if (libraryIndex < 0 || page < 0 || libraryIndex > 100000 || page >= MAX_PAGES) {
    throw absError(400, 'Invalid cursor');
  }
  return { libraryIndex, page };
}

export function createCatalog(authenticatedJson) {
  if (typeof authenticatedJson !== 'function') {
    throw new TypeError('authenticatedJson must be a function');
  }

  const objectCache = new WeakMap();
  const primitiveCache = new Map();

  function isObjectToken(token) {
    return token !== null && (typeof token === 'object' || typeof token === 'function');
  }

  function prunePrimitiveCache() {
    const current = Date.now();
    for (const [key, entry] of primitiveCache) {
      if (entry.expiresAt <= current) primitiveCache.delete(key);
    }
    while (primitiveCache.size > 500) {
      const first = primitiveCache.keys().next().value;
      primitiveCache.delete(first);
    }
  }

  function readCache(token) {
    const current = Date.now();
    if (isObjectToken(token)) {
      const entry = objectCache.get(token);
      if (!entry) return null;
      if (entry.expiresAt <= current) {
        objectCache.delete(token);
        return null;
      }
      return entry;
    }
    if (typeof token !== 'string') return null;
    const entry = primitiveCache.get(token);
    if (!entry) return null;
    if (entry.expiresAt <= current) {
      primitiveCache.delete(token);
      return null;
    }
    return entry;
  }

  function writeCache(token, entry) {
    if (isObjectToken(token)) {
      objectCache.set(token, entry);
      return;
    }
    if (typeof token === 'string') {
      prunePrimitiveCache();
      primitiveCache.set(token, entry);
    }
  }

  async function callUpstream(token, path) {
    try {
      return await authenticatedJson(token, path);
    } catch (err) {
      if (err && typeof err.status === 'number') throw err;
      throw absError(502, 'Audiobookshelf request failed');
    }
  }

  async function loadLibraries(token, forceFresh) {
    if (!forceFresh) {
      const cached = readCache(token);
      if (cached) return cached;
    }

    const payload = await callUpstream(token, '/api/libraries');
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.libraries)) {
      throw absError(502, 'Invalid libraries response from Audiobookshelf');
    }

    const ids = [];
    const seenIds = new Set();
    for (const library of payload.libraries) {
      if (!library || typeof library !== 'object' || library.mediaType !== 'book') continue;
      const id = normalizeIdentifier(library.id);
      if (!id) throw absError(502, 'Invalid library id from Audiobookshelf');
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      ids.push(id);
    }

    const entry = {
      ids,
      expiresAt: Date.now() + LIBRARY_CACHE_TTL_MS,
      lastPages: new Map(),
    };
    writeCache(token, entry);
    return entry;
  }

  function repeatedPage(entry, libraryIndex, page, books) {
    if (!entry.lastPages || books.length === 0) return false;
    const prior = entry.lastPages.get(libraryIndex);
    if (!prior || page <= prior.page) return false;
    if (prior.ids.size === 0) return false;
    let allSeen = true;
    for (const book of books) {
      if (!prior.ids.has(book.id)) {
        allSeen = false;
        break;
      }
    }
    return allSeen;
  }

  function rememberPage(entry, libraryIndex, page, books) {
    if (!entry.lastPages) entry.lastPages = new Map();
    const prior = entry.lastPages.get(libraryIndex);
    if (prior && page < prior.page) return;
    entry.lastPages.set(libraryIndex, {
      page,
      ids: new Set(books.map((book) => book.id)),
    });
  }

  async function fetchLibraryPage(token, entry, libraryIndex, page, limit) {
    const libraryId = entry.ids[libraryIndex];
    const encodedLibraryId = encodeIdentifier(libraryId, 'library id', 502);
    const path = `/api/libraries/${encodedLibraryId}/items?limit=${limit}&page=${page}&minified=1&sort=media.metadata.title`;
    const payload = await callUpstream(token, path);
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) {
      throw absError(502, 'Invalid library items response from Audiobookshelf');
    }

    let total = null;
    if (payload.total !== undefined && payload.total !== null) {
      if (typeof payload.total !== 'number' || !Number.isFinite(payload.total) ||
          payload.total < 0 || !Number.isInteger(payload.total)) {
        throw absError(502, 'Invalid library items response from Audiobookshelf');
      }
      total = payload.total;
    }

    const results = payload.results;
    const seen = new Set();
    const books = [];
    for (const item of results) {
      const mapped = mapBookSummary(item);
      if (!mapped) continue;
      if (seen.has(mapped.id)) continue;
      seen.add(mapped.id);
      books.push(mapped);
    }

    const wasRepeated = repeatedPage(entry, libraryIndex, page, books);
    rememberPage(entry, libraryIndex, page, books);

    let more = false;
    if (!wasRepeated && results.length > 0 && books.length > 0) {
      if (total !== null) {
        more = page * limit + results.length < total;
      } else {
        more = results.length >= limit;
      }
    }

    let nextCursor = null;
    if (more) {
      if (limit === FIRST_PAGE_LIMIT && page === 0) {
        nextCursor = `${libraryIndex}:0`;
      } else {
        if (page + 1 >= MAX_PAGES) {
          throw absError(502, 'Audiobookshelf pagination exceeded limit');
        }
        nextCursor = `${libraryIndex}:${page + 1}`;
      }
    } else {
      const nextLibraryIndex = libraryIndex + 1;
      if (nextLibraryIndex < entry.ids.length) {
        nextCursor = `${nextLibraryIndex}:0`;
      }
    }

    return { books, nextCursor };
  }

  async function bookPage(token, cursor) {
    if (cursor === 'start') {
      const entry = await loadLibraries(token, true);
      if (entry.ids.length === 0) return { books: [], nextCursor: null };
      return fetchLibraryPage(token, entry, 0, 0, FIRST_PAGE_LIMIT);
    }

    const parsed = parseCursorSyntax(cursor);
    let entry = readCache(token);
    if (!entry) entry = await loadLibraries(token, false);
    if (parsed.libraryIndex >= entry.ids.length) {
      throw absError(400, 'Invalid cursor');
    }
    return fetchLibraryPage(token, entry, parsed.libraryIndex, parsed.page, PAGE_LIMIT);
  }

  return { bookPage };
}
