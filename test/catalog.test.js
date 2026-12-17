import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCatalog,
  mapBookSummary,
  resolveAuthor,
  resolveTitle,
} from '../server/catalog.js';

function makeItem(index, prefix = 'book') {
  return {
    id: `${prefix}-${index}`,
    media: {
      duration: 100 + index,
      metadata: {
        title: `Title ${index}`,
        authorName: `Author ${index}`,
      },
    },
  };
}

function makeBooks(count, prefix = 'book') {
  const books = [];
  for (let i = 0; i < count; i += 1) books.push(makeItem(i, prefix));
  return books;
}

function createMock(libraries, options = {}) {
  const calls = [];
  const itemsCalls = [];
  const libraryCalls = [];
  const state = { libraryCalls, itemsCalls };

  async function authenticatedJson(token, path) {
    const call = { token, path };
    calls.push(call);

    if (path === '/api/libraries') {
      libraryCalls.push(call);
      if (options.onLibraries) return options.onLibraries(token, call);
      return {
        libraries: libraries.map((library) => {
          if (library.listItem) return library.listItem;
          return { id: library.id, mediaType: library.mediaType };
        }),
      };
    }

    const match = /^\/api\/libraries\/([^/]+)\/items\?limit=(\d+)&page=(\d+)&minified=1&sort=media\.metadata\.title$/.exec(path);
    if (!match) {
      const err = new Error(`Unexpected path: ${path}`);
      err.status = 502;
      throw err;
    }

    const encodedId = match[1];
    const id = decodeURIComponent(encodedId);
    const limit = Number(match[2]);
    const page = Number(match[3]);
    const itemCall = { token, path, encodedId, id, limit, page };
    itemsCalls.push(itemCall);

    if (options.onItems) {
      return options.onItems(itemCall, state);
    }

    const library = libraries.find((entry) => entry.id === id);
    if (!library) {
      const err = new Error(`Unknown library: ${id}`);
      err.status = 404;
      throw err;
    }

    const all = library.books || [];
    const pageSize = options.pageSize ? options.pageSize(library, limit) : limit;
    const start = page * pageSize;
    const results = all.slice(start, start + pageSize);
    const payload = { results };
    if (!options.omitTotal) payload.total = all.length;
    return payload;
  }

  return { authenticatedJson, calls, libraryCalls, itemsCalls };
}

async function collectAll(catalog, token, firstCursor = 'start') {
  const collected = new Map();
  const rawResponses = [];
  const cursors = [];
  let cursor = firstCursor;
  let guard = 0;

  while (true) {
    guard += 1;
    assert.ok(guard < 100, 'pagination did not terminate');
    const page = await catalog.bookPage(token, cursor);
    rawResponses.push(page);
    for (const book of page.books) {
      if (!collected.has(book.id)) collected.set(book.id, book);
    }
    cursors.push(cursor);
    if (page.nextCursor === null) break;
    assert.equal(typeof page.nextCursor, 'string');
    assert.notEqual(page.nextCursor, cursor, 'cursor must advance');
    cursor = page.nextCursor;
  }

  return { collected, rawResponses, cursors };
}

test('catalog exports the shared book summary helpers copied from abs', () => {
  const item = {
    id: 42,
    media: {
      duration: '123.5',
      metadata: {
        title: 'A Title',
        authors: [{ name: 'First Author' }, { name: 'Second Author' }],
      },
    },
  };
  assert.deepEqual(mapBookSummary(item), {
    id: '42',
    title: 'A Title',
    author: 'First Author, Second Author',
    duration: 123.5,
  });
  assert.equal(mapBookSummary(null), null);
  assert.equal(mapBookSummary({ id: '' }), null);
  assert.equal(resolveAuthor({ authors: 'Solo Author' }), 'Solo Author');
  assert.equal(resolveAuthor({ authors: ['One', 'Two'] }), 'One, Two');
  assert.equal(resolveAuthor(null), '');
  assert.equal(resolveTitle({ title: 'Hello' }), 'Hello');
  assert.equal(resolveTitle({ title: 5 }), '');
  assert.equal(resolveTitle(undefined), '');
});

test('first request asks for only 20 of 2300 books and full pagination has no missing ids', async () => {
  const libraries = [{ id: 'lib-a', mediaType: 'book', books: makeBooks(2300) }];
  const mock = createMock(libraries);
  const catalog = createCatalog(mock.authenticatedJson);
  const token = { accessToken: 'secret-token-a' };

  const first = await catalog.bookPage(token, 'start');
  assert.equal(first.books.length, 20);
  assert.equal(first.nextCursor, '0:0');
  assert.equal(mock.itemsCalls.length, 1);
  const firstCall = mock.itemsCalls[0];
  assert.equal(firstCall.id, 'lib-a');
  assert.equal(firstCall.limit, 20);
  assert.equal(firstCall.page, 0);
  assert.equal(firstCall.path, '/api/libraries/lib-a/items?limit=20&page=0&minified=1&sort=media.metadata.title');
  assert.deepEqual(first.books[0], {
    id: 'book-0',
    title: 'Title 0',
    author: 'Author 0',
    duration: 100,
  });

  const collected = new Map();
  for (const book of first.books) collected.set(book.id, book);
  let cursor = first.nextCursor;
  let guard = 0;
  while (cursor !== null) {
    guard += 1;
    assert.ok(guard < 100);
    const page = await catalog.bookPage(token, cursor);
    for (const book of page.books) {
      if (!collected.has(book.id)) collected.set(book.id, book);
    }
    cursor = page.nextCursor;
  }

  assert.equal(collected.size, 2300);
  for (let i = 0; i < 2300; i += 1) {
    assert.ok(collected.has(`book-${i}`), `missing book-${i}`);
  }

  assert.equal(mock.libraryCalls.length, 1);
  const limit20Calls = mock.itemsCalls.filter((call) => call.limit === 20);
  assert.equal(limit20Calls.length, 1);
  assert.equal(limit20Calls[0].page, 0);
  for (const call of mock.itemsCalls.slice(1)) {
    assert.equal(call.limit, 200);
    assert.equal(call.id, 'lib-a');
  }
  const pageSequence = mock.itemsCalls.slice(1).map((call) => call.page);
  assert.deepEqual(pageSequence, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(mock.itemsCalls.length, 13);

  const sorts = mock.itemsCalls.map(
    (call) => new URLSearchParams(call.path.split('?')[1]).get('sort')
  );
  assert.equal(sorts.length, 13);
  assert.deepEqual(new Set(sorts), new Set(['media.metadata.title']));
});

test('multiple book libraries paginate in order and non-book libraries are skipped', async () => {
  const libraries = [
    { id: 'lib-podcasts', mediaType: 'podcast', books: makeBooks(5, 'pod') },
    { id: 'lib-a', mediaType: 'book', books: makeBooks(25, 'a') },
    { id: 'lib-b', mediaType: 'book', books: makeBooks(5, 'b') },
  ];
  const mock = createMock(libraries);
  const catalog = createCatalog(mock.authenticatedJson);
  const token = { accessToken: 'multi-token' };

  const { collected, rawResponses, cursors } = await collectAll(catalog, token);

  assert.deepEqual(cursors, ['start', '0:0', '1:0']);
  assert.equal(rawResponses[0].nextCursor, '0:0');
  assert.equal(rawResponses[1].nextCursor, '1:0');
  assert.equal(rawResponses[2].nextCursor, null);
  assert.equal(rawResponses[0].books.length, 20);
  assert.equal(rawResponses[1].books.length, 25);
  assert.equal(rawResponses[2].books.length, 5);
  assert.equal(collected.size, 30);
  for (let i = 0; i < 25; i += 1) assert.ok(collected.has(`a-${i}`));
  for (let i = 0; i < 5; i += 1) assert.ok(collected.has(`b-${i}`));

  assert.equal(mock.libraryCalls.length, 1);
  const requestedIds = new Set(mock.itemsCalls.map((call) => call.id));
  assert.deepEqual(requestedIds, new Set(['lib-a', 'lib-b']));
  assert.equal(mock.itemsCalls.filter((call) => call.id === 'lib-a' && call.limit === 200).length, 1);
  assert.equal(mock.itemsCalls.filter((call) => call.id === 'lib-b' && call.limit === 200).length, 1);
  assert.ok(mock.itemsCalls.every((call) => call.path.endsWith('&sort=media.metadata.title')));
});

test('empty library advances to the next library, and empty catalog returns null', async () => {
  const libraries = [
    { id: 'lib-empty', mediaType: 'book', books: [] },
    { id: 'lib-b', mediaType: 'book', books: makeBooks(3, 'b') },
  ];
  const mock = createMock(libraries);
  const catalog = createCatalog(mock.authenticatedJson);
  const token = { accessToken: 'empty-token' };

  const first = await catalog.bookPage(token, 'start');
  assert.deepEqual(first, { books: [], nextCursor: '1:0' });
  const second = await catalog.bookPage(token, '1:0');
  assert.equal(second.books.length, 3);
  assert.equal(second.nextCursor, null);

  const noBooksMock = createMock([{ id: 'lib-pod', mediaType: 'podcast', books: [] }]);
  const noBooksCatalog = createCatalog(noBooksMock.authenticatedJson);
  assert.deepEqual(
    await noBooksCatalog.bookPage({ accessToken: 'none' }, 'start'),
    { books: [], nextCursor: null }
  );
});

test('invalid cursors fail with status 400 and malformed syntax makes no upstream calls', async () => {
  let calls = 0;
  const catalogNoCalls = createCatalog(async () => {
    calls += 1;
    return { libraries: [{ id: 'lib-a', mediaType: 'book' }] };
  });
  const token = { accessToken: 'cursor-token' };

  const syntaxInvalid = [
    '',
    'bogus',
    '0',
    '0:',
    ':0',
    '-1:0',
    '0:-1',
    '0:0:0',
    '0:1.5',
    '1.5:0',
    ' 0:0',
    '0:0 ',
    '../0:0',
    '0:0x1',
    '00x:0',
    null,
    undefined,
    5,
    {},
  ];
  for (const cursor of syntaxInvalid) {
    await assert.rejects(
      () => catalogNoCalls.bookPage(token, cursor),
      (err) => {
        assert.equal(err.status, 400);
        assert.match(err.message, /cursor/i);
        assert.ok(!err.message.includes('cursor-token'));
        return true;
      },
      `cursor ${JSON.stringify(cursor)} should be rejected`
    );
  }
  assert.equal(calls, 0);

  const mock = createMock([{ id: 'lib-a', mediaType: 'book', books: makeBooks(10) }]);
  const catalog = createCatalog(mock.authenticatedJson);
  await catalog.bookPage(token, 'start');

  const rangeInvalid = [
    '1:0',
    '999:0',
    '0:500',
    '0:501',
    '999999999999999999999999:0',
    '0:999999999999999999999999',
  ];
  for (const cursor of rangeInvalid) {
    await assert.rejects(
      () => catalog.bookPage(token, cursor),
      (err) => {
        assert.equal(err.status, 400);
        assert.match(err.message, /cursor/i);
        return true;
      },
      `cursor ${cursor} should be rejected`
    );
  }
});

test('library cache is isolated per token object and refreshed at start and after five minutes', async () => {
  const originalNow = Date.now;
  let now = 1000000;
  Date.now = () => now;
  try {
    const mock = createMock([], {
      onLibraries: (token) => {
        if (token.accessToken === 'secret-a') {
          return {
            libraries: [{ id: 'lib-a', mediaType: 'book', books: makeBooks(300, 'a') }],
          };
        }
        return {
          libraries: [{ id: 'lib-b', mediaType: 'book', books: makeBooks(30, 'b') }],
        };
      },
      onItems: (call) => {
        const prefix = call.id === 'lib-a' ? 'a' : 'b';
        const all = makeBooks(call.id === 'lib-a' ? 300 : 30, prefix);
        const start = call.page * call.limit;
        return { results: all.slice(start, start + call.limit), total: all.length };
      },
    });
    const catalog = createCatalog(mock.authenticatedJson);
    const tokenA = { accessToken: 'secret-a' };
    const tokenB = { accessToken: 'secret-b' };

    const startA = await catalog.bookPage(tokenA, 'start');
    const startB = await catalog.bookPage(tokenB, 'start');
    assert.equal(startA.nextCursor, '0:0');
    assert.equal(startB.nextCursor, '0:0');

    const pageA = await catalog.bookPage(tokenA, '0:0');
    const pageB = await catalog.bookPage(tokenB, '0:0');
    assert.ok(pageA.books.every((book) => book.id.startsWith('a-')));
    assert.ok(pageB.books.every((book) => book.id.startsWith('b-')));
    assert.equal(pageA.books.length, 200);
    assert.equal(pageB.books.length, 30);

    assert.equal(mock.libraryCalls.length, 2);
    const libACalls = mock.libraryCalls.filter((call) => call.token === tokenA);
    const libBCalls = mock.libraryCalls.filter((call) => call.token === tokenB);
    assert.equal(libACalls.length, 1);
    assert.equal(libBCalls.length, 1);

    assert.equal(mock.itemsCalls.filter((call) => call.id === 'lib-a').length, 2);
    assert.equal(mock.itemsCalls.filter((call) => call.id === 'lib-b').length, 2);
    assert.ok(mock.itemsCalls.every((call) => call.token === tokenA || call.token === tokenB));

    await catalog.bookPage(tokenA, 'start');
    assert.equal(mock.libraryCalls.filter((call) => call.token === tokenA).length, 2);

    now += 5 * 60 * 1000 + 1;
    await catalog.bookPage(tokenA, '0:1');
    assert.equal(mock.libraryCalls.filter((call) => call.token === tokenA).length, 3);
    assert.equal(mock.libraryCalls.filter((call) => call.token === tokenB).length, 1);
  } finally {
    Date.now = originalNow;
  }
});

test('missing total advances on full pages and stops on a partial page', async () => {
  const mock = createMock([{ id: 'lib-a', mediaType: 'book', books: makeBooks(450) }], {
    omitTotal: true,
  });
  const catalog = createCatalog(mock.authenticatedJson);
  const token = { accessToken: 'no-total' };

  const first = await catalog.bookPage(token, 'start');
  assert.equal(first.nextCursor, '0:0');
  const page0 = await catalog.bookPage(token, '0:0');
  assert.equal(page0.books.length, 200);
  assert.equal(page0.nextCursor, '0:1');
  const page1 = await catalog.bookPage(token, '0:1');
  assert.equal(page1.books.length, 200);
  assert.equal(page1.nextCursor, '0:2');
  const page2 = await catalog.bookPage(token, '0:2');
  assert.equal(page2.books.length, 50);
  assert.equal(page2.nextCursor, null);
});

test('a repeated upstream page is guarded and does not loop forever', async () => {
  function repeatedHandler(call) {
    if (call.page === 0 && call.limit === 20) {
      return { results: makeBooks(20).slice(0, 20), total: 1000 };
    }
    return { results: makeBooks(200), total: 1000 };
  }
  const mock = createMock([{ id: 'lib-a', mediaType: 'book' }], { onItems: repeatedHandler });
  const catalog = createCatalog(mock.authenticatedJson);
  const token = { accessToken: 'repeat-token' };

  const first = await catalog.bookPage(token, 'start');
  assert.equal(first.nextCursor, '0:0');
  const page0 = await catalog.bookPage(token, '0:0');
  assert.equal(page0.nextCursor, '0:1');
  const repeated = await catalog.bookPage(token, '0:1');
  assert.equal(repeated.books.length, 200);
  assert.equal(repeated.nextCursor, null);
});

test('partial page with a known total still advances', async () => {
  const mock = createMock([{ id: 'lib-a', mediaType: 'book' }], {
    onItems: (call) => ({
      results: makeBooks(50).slice(0, Math.min(call.limit, 50)),
      total: 120,
    }),
  });
  const catalog = createCatalog(mock.authenticatedJson);
  const token = { accessToken: 'partial-token' };

  const first = await catalog.bookPage(token, 'start');
  assert.equal(first.books.length, 20);
  assert.equal(first.nextCursor, '0:0');
  const page = await catalog.bookPage(token, '0:0');
  assert.equal(page.books.length, 50);
  assert.equal(page.nextCursor, '0:1');
});

test('invalid upstream responses and traversal library ids fail safely with status 502', async () => {
  const token = { accessToken: 'upstream-token' };

  const badLibrary = createMock([{ id: '../escape', mediaType: 'book', books: [] }]);
  const catalogBadLibrary = createCatalog(badLibrary.authenticatedJson);
  await assert.rejects(
    () => catalogBadLibrary.bookPage(token, 'start'),
    (err) => {
      assert.equal(err.status, 502);
      assert.match(err.message, /library id/i);
      return true;
    }
  );
  assert.equal(badLibrary.itemsCalls.length, 0);

  const badList = createCatalog(async () => ({ libraries: 'nope' }));
  await assert.rejects(() => badList.bookPage(token, 'start'), { status: 502 });

  const badItems = createMock([{ id: 'lib-a', mediaType: 'book' }], {
    onItems: () => ({ results: 'nope', total: 1 }),
  });
  const catalogBadItems = createCatalog(badItems.authenticatedJson);
  await assert.rejects(() => catalogBadItems.bookPage(token, 'start'), { status: 502 });

  const badTotal = createMock([{ id: 'lib-a', mediaType: 'book' }], {
    onItems: () => ({ results: [], total: '12' }),
  });
  const catalogBadTotal = createCatalog(badTotal.authenticatedJson);
  await assert.rejects(() => catalogBadTotal.bookPage(token, 'start'), { status: 502 });

  const plainFailure = createCatalog(async () => {
    throw new Error('boom with secret-upstream-token');
  });
  await assert.rejects(
    () => plainFailure.bookPage(token, 'start'),
    (err) => {
      assert.equal(err.status, 502);
      assert.ok(!err.message.includes('secret-upstream-token'));
      return true;
    }
  );

  const safeIdMock = createMock([
    { id: 'lib_1.2-3~x', mediaType: 'book', books: makeBooks(1, 'safe') },
  ]);
  const catalogSafeId = createCatalog(safeIdMock.authenticatedJson);
  const page = await catalogSafeId.bookPage(token, 'start');
  assert.equal(page.books.length, 1);
  assert.equal(safeIdMock.itemsCalls[0].path,
    '/api/libraries/lib_1.2-3~x/items?limit=20&page=0&minified=1&sort=media.metadata.title');
});
