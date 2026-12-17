import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Rooms } from '../server/rooms.js';

const OWNER = { id: 'u1', name: 'Owner' };
const MEMBER = { id: 'u2', name: 'Member' };
const STRANGER = { id: 'u3', name: 'Stranger' };

const BOOK = {
  id: 'b1',
  title: 'Book One',
  author: 'Author One',
  duration: 100,
  tracks: [{ start: 0, duration: 50, ino: 'secret-ino-1' }, { start: 50, duration: 50, ino: 'secret-ino-2' }],
  chapters: [{ title: 'Ch 1', start: 0, end: 40 }, { title: 'Ch 2', start: 40, end: 100 }],
};
const BOOK2 = {
  id: 'b2',
  title: 'Book Two',
  author: 'Author Two',
  duration: 200,
  tracks: [{ start: 0, duration: 200, ino: 'secret-ino-3' }],
  chapters: [{ title: 'Only', start: 0, end: 200 }],
};

function makeDb() {
  return new DatabaseSync(':memory:');
}

function withClock(t) {
  const realNow = Date.now;
  let now = 1_700_000_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });
  return {
    advance(ms) { now += ms; },
    now() { return now; },
  };
}

const ownerVisitor = { sid: 's-owner', name: 'Owner', user: OWNER };
const memberVisitor = { sid: 's-member', name: 'Member', user: MEMBER };
const anonVisitor = { sid: 's-anon', name: 'Guest', user: null };

function assertThrowsStatus(fn, status) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof Error);
    assert.equal(err.status, status);
    return true;
  });
}

test('create, get, state shape hides token and ino', (t) => {
  const clock = withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const roomId = rooms.create(OWNER, BOOK, 'tok-1');
  assert.equal(typeof roomId, 'string');
  assert.ok(roomId.length > 0);

  const room = rooms.get(roomId);
  assert.equal(room.token, 'tok-1');
  assert.equal(room.book.id, 'b1');

  const state = rooms.state(roomId, ownerVisitor);
  assert.equal(state.title, 'Book One');
  assert.equal(state.author, 'Author One');
  assert.equal(state.duration, 100);
  assert.equal(state.position, 0);
  assert.equal(state.playing, false);
  assert.equal(state.rate, 1);
  assert.equal(state.guestControl, false);
  assert.equal(state.isOwner, true);
  assert.equal(state.canControl, true);
  assert.equal(state.name, 'Owner');
  assert.deepEqual(state.tracks, [{ start: 0, duration: 50 }, { start: 50, duration: 50 }]);
  assert.deepEqual(state.chapters, [{ title: 'Ch 1', start: 0, end: 40 }, { title: 'Ch 2', start: 40, end: 100 }]);
  assert.deepEqual(state.listeners, [{ name: 'Owner', owner: true }]);
  assert.ok(!('token' in state));
  assert.ok(!JSON.stringify(state).includes('secret-ino'));
  assert.ok(!JSON.stringify(state).includes('tok-1'));

  const h = rooms.history(OWNER);
  assert.equal(h.length, 1);
  assert.equal(h[0].title, 'Book One');
  assert.equal(h[0].author, 'Author One');
  assert.equal(h[0].bookId, 'b1');
  assert.equal(h[0].duration, 100);
  assert.equal(h[0].position, 0);
  assert.equal(h[0].roomId, roomId);
  assert.ok(!JSON.stringify(h).includes('tok-1'));
  assert.equal(clock.now(), 1_700_000_000_000);
});

test('permissions, validation and atomic patches', (t) => {
  withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const roomId = rooms.create(OWNER, BOOK, 'tok-perm');

  // guest control defaults false
  assert.equal(rooms.state(roomId, anonVisitor).canControl, false);
  assertThrowsStatus(() => rooms.state(roomId, anonVisitor, { playing: true }), 403);
  assertThrowsStatus(() => rooms.state(roomId, memberVisitor, { position: 10 }), 403);
  assertThrowsStatus(() => rooms.state(roomId, memberVisitor, { guestControl: true }), 403);
  assertThrowsStatus(() => rooms.state(roomId, anonVisitor, { rate: 2 }), 403);

  // owner can enable guest control and control directly
  let s = rooms.state(roomId, ownerVisitor, { guestControl: true });
  assert.equal(s.guestControl, true);
  assert.equal(s.canControl, true);

  // guest control now permits anonymous playback control
  s = rooms.state(roomId, anonVisitor, { playing: true, position: 12, rate: 1.5 });
  assert.equal(s.playing, true);
  assert.equal(s.position, 12);
  assert.equal(s.rate, 1.5);
  assert.equal(s.canControl, true);
  assert.equal(s.isOwner, false);

  // invalid rate rejects and leaves state unchanged (atomic)
  assertThrowsStatus(() => rooms.state(roomId, anonVisitor, { rate: 3.5, position: 99 }), 400);
  s = rooms.state(roomId, anonVisitor);
  assert.equal(s.rate, 1.5);
  assert.equal(s.position, 12);

  assertThrowsStatus(() => rooms.state(roomId, anonVisitor, { rate: 2, bogus: 1 }), 400);
  assert.equal(rooms.state(roomId, anonVisitor).rate, 1.5);

  assertThrowsStatus(() => rooms.state(roomId, anonVisitor, { playing: 'yes' }), 400);
  assertThrowsStatus(() => rooms.state(roomId, anonVisitor, { position: Number.POSITIVE_INFINITY }), 400);
  assertThrowsStatus(() => rooms.state(roomId, anonVisitor, { position: Number.NaN }), 400);
  assertThrowsStatus(() => rooms.state(roomId, anonVisitor, { rate: 0.4 }), 400);
  assertThrowsStatus(() => rooms.state(roomId, ownerVisitor, { guestControl: 'true' }), 400);

  // position clamps to [0, duration]
  s = rooms.state(roomId, anonVisitor, { position: -5 });
  assert.equal(s.position, 0);
  s = rooms.state(roomId, anonVisitor, { position: 500 });
  assert.equal(s.position, 100);
  assert.equal(s.playing, false);

  // rate bounds accepted
  assert.equal(rooms.state(roomId, anonVisitor, { rate: 0.5 }).rate, 0.5);
  assert.equal(rooms.state(roomId, anonVisitor, { rate: 3 }).rate, 3);

  // non-owner cannot end; owner can
  assertThrowsStatus(() => rooms.end(roomId, memberVisitor), 403);
  assertThrowsStatus(() => rooms.end(roomId, anonVisitor), 403);
  rooms.end(roomId, ownerVisitor);
  assertThrowsStatus(() => rooms.get(roomId), 404);
  assertThrowsStatus(() => rooms.state(roomId, ownerVisitor), 404);
  assertThrowsStatus(() => rooms.end(roomId, ownerVisitor), 404);
  assert.equal(rooms.history(OWNER)[0].roomId, null);
});

test('clock anchoring, pause, rate and pause at end', (t) => {
  const clock = withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const roomId = rooms.create(OWNER, BOOK, 'tok-clock');
  rooms.state(roomId, ownerVisitor, { playing: true });

  clock.advance(5_000);
  let s = rooms.state(roomId, ownerVisitor);
  assert.equal(s.playing, true);
  assert.equal(s.position, 5);

  // changing rate preserves current position
  s = rooms.state(roomId, ownerVisitor, { rate: 2 });
  assert.equal(s.rate, 2);
  assert.equal(s.position, 5);

  clock.advance(3_000);
  s = rooms.state(roomId, ownerVisitor);
  assert.equal(s.position, 11);

  // pause freezes position
  s = rooms.state(roomId, ownerVisitor, { playing: false });
  assert.equal(s.position, 11);
  clock.advance(10_000);
  s = rooms.state(roomId, ownerVisitor);
  assert.equal(s.position, 11);
  assert.equal(s.playing, false);

  // resume and play past end pauses at duration
  rooms.state(roomId, ownerVisitor, { playing: true });
  clock.advance(100_000);
  s = rooms.state(roomId, ownerVisitor);
  assert.equal(s.position, 100);
  assert.equal(s.playing, false);
  // history reflects paused position at end
  const h = rooms.history(OWNER)[0];
  assert.equal(h.position, 100);
  assert.equal(h.roomId, roomId);
  assert.equal(h.duration, 100);
});

test('listeners prune after 8s and rooms expire after 30min idle', (t) => {
  const clock = withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const roomId = rooms.create(OWNER, BOOK, 'tok-listen');
  const expirySignal = rooms.get(roomId).mediaController.signal;
  assert.equal(expirySignal.aborted, false);
  rooms.state(roomId, ownerVisitor);
  rooms.state(roomId, anonVisitor);
  let s = rooms.state(roomId, memberVisitor);
  assert.equal(s.listeners.length, 3);
  assert.deepEqual(s.listeners.map((l) => ({ name: l.name, owner: l.owner })), [
    { name: 'Owner', owner: true },
    { name: 'Guest', owner: false },
    { name: 'Member', owner: false },
  ]);

  clock.advance(9_000);
  s = rooms.state(roomId, ownerVisitor);
  assert.equal(s.listeners.length, 1);
  assert.equal(s.listeners[0].name, 'Owner');

  // idle expiry is based on polls
  clock.advance(30 * 60 * 1000);
  assertThrowsStatus(() => rooms.state(roomId, ownerVisitor), 404);
  assert.equal(expirySignal.aborted, true);
  assertThrowsStatus(() => rooms.get(roomId), 404);
  assert.equal(rooms.history(OWNER)[0].roomId, null);
});

test('membership persistence, shared history, non-participant rejection', (t) => {
  const clock = withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const roomId = rooms.create(OWNER, BOOK, 'tok-member-123');
  rooms.state(roomId, ownerVisitor, { playing: true });
  clock.advance(4_000);
  rooms.state(roomId, memberVisitor);
  rooms.state(roomId, anonVisitor);

  const memberships = db.prepare('SELECT history_id, user_id, name, owner FROM memberships ORDER BY user_id').all();
  assert.equal(memberships.length, 2);
  assert.deepEqual(memberships.map((m) => ({ ...m })), [
    { history_id: rooms.get(roomId).historyId, user_id: 'u1', name: 'Owner', owner: 1 },
    { history_id: rooms.get(roomId).historyId, user_id: 'u2', name: 'Member', owner: 0 },
  ]);

  // token is not persisted anywhere in sqlite
  const raw = JSON.stringify(db.prepare('SELECT * FROM history').all()) + JSON.stringify(memberships);
  assert.ok(!raw.includes('tok-member-123'));

  // shared history visible to both participants, not anonymous/stranger
  const ownerHistory = rooms.history(OWNER);
  const memberHistory = rooms.history(MEMBER);
  assert.equal(ownerHistory.length, 1);
  assert.equal(memberHistory.length, 1);
  assert.equal(ownerHistory[0].id, memberHistory[0].id);
  assert.equal(memberHistory[0].position, 4);
  assert.equal(rooms.history(STRANGER).length, 0);

  // non-participant cannot resume
  rooms.end(roomId, ownerVisitor);
  assertThrowsStatus(() => rooms.create(STRANGER, BOOK, 'tok-stranger', ownerHistory[0].id), 403);

  // participant can resume; reuse history id and position; resumer becomes sole owner
  const resumedId = rooms.create(MEMBER, BOOK, 'tok-resumed', ownerHistory[0].id);
  const resumedState = rooms.state(resumedId, memberVisitor);
  assert.equal(resumedState.playing, false);
  assert.equal(resumedState.position, 4);
  assert.equal(resumedState.isOwner, true);
  assert.equal(resumedState.canControl, true);
  const oldOwnerState = rooms.state(resumedId, ownerVisitor);
  assert.equal(oldOwnerState.isOwner, false);
  assert.equal(oldOwnerState.canControl, false);
  const memberFlags = db
    .prepare('SELECT user_id, owner FROM memberships WHERE history_id = ? ORDER BY user_id')
    .all(ownerHistory[0].id);
  assert.deepEqual(memberFlags.map((m) => ({ ...m })), [
    { user_id: 'u1', owner: 0 },
    { user_id: 'u2', owner: 1 },
  ]);
  const hist = rooms.history(MEMBER).find((h) => h.id === ownerHistory[0].id);
  assert.ok(hist);
  assert.equal(hist.roomId, resumedId);
  assert.equal(rooms.history(MEMBER)[0].id, ownerHistory[0].id);
  assert.equal(rooms.history(OWNER)[0].id, ownerHistory[0].id);

  // old owner cannot control or end; new owner can
  assertThrowsStatus(() => rooms.state(resumedId, ownerVisitor, { position: 20 }), 403);
  assertThrowsStatus(() => rooms.state(resumedId, ownerVisitor, { guestControl: true }), 403);
  assertThrowsStatus(() => rooms.end(resumedId, ownerVisitor), 403);
  assert.equal(rooms.state(resumedId, memberVisitor, { position: 20 }).position, 20);
  assert.equal(rooms.state(resumedId, memberVisitor, { guestControl: true }).guestControl, true);
  // new owner can end later; guest toggle resets on the next resume
  assert.throws(() => rooms.create(OWNER, BOOK, 'tok-active', ownerHistory[0].id), (e) => e.status === 409);
  rooms.end(resumedId, memberVisitor);
  const resetId = rooms.create(OWNER, BOOK, 'tok-reset', ownerHistory[0].id);
  const resetState = rooms.state(resetId, ownerVisitor);
  assert.equal(resetState.guestControl, false);
  assert.equal(resetState.isOwner, true);
  assert.equal(resetState.position, 20);
  rooms.end(resetId, ownerVisitor);
  assertThrowsStatus(() => rooms.create(OWNER, BOOK2, 'tok-wrong', ownerHistory[0].id), 409);

  // unknown history -> 404
  assertThrowsStatus(() => rooms.create(OWNER, BOOK, 'tok-none', 'missing-history'), 404);

  // resume rotated link and persistence: old link expired, new token works
  const rotatedId = rooms.create(OWNER, BOOK, 'tok-rotated', ownerHistory[0].id);
  assert.notEqual(rotatedId, resumedId);
  assert.notEqual(rotatedId, roomId);
  assertThrowsStatus(() => rooms.get(resumedId), 404);
  assert.equal(rooms.get(rotatedId).token, 'tok-rotated');
  assert.equal(rooms.state(rotatedId, ownerVisitor).position, 20);
  assert.equal(rooms.history(OWNER)[0].id, ownerHistory[0].id);
  assert.equal(rooms.history(OWNER)[0].roomId, rotatedId);
});

test('object token is retained by reference and refreshable', (t) => {
  withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const token = { value: 'initial', rotatedAt: 0 };
  const roomId = rooms.create(OWNER, BOOK, token);
  assert.equal(rooms.get(roomId).token, token);
  token.value = 'refreshed';
  token.rotatedAt = 123;
  assert.equal(rooms.get(roomId).token.value, 'refreshed');
  assert.equal(rooms.get(roomId).token.rotatedAt, 123);

  rooms.state(roomId, ownerVisitor, { position: 15 });
  rooms.end(roomId, ownerVisitor);
  const nextToken = { value: 'next' };
  const nextId = rooms.create(OWNER, BOOK, nextToken, rooms.history(OWNER)[0].id);
  assert.notEqual(rooms.get(nextId).token, token);
  assert.equal(rooms.get(nextId).token, nextToken);
  assert.notEqual(nextId, roomId);

  assertThrowsStatus(() => rooms.create(OWNER, BOOK, null), 400);
  assertThrowsStatus(() => rooms.create(OWNER, BOOK, ''), 400);
});

test('no listeners auto-pauses at prune time and preserves progress', (t) => {
  const clock = withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const roomId = rooms.create(OWNER, BOOK, 'tok-pause');
  rooms.state(roomId, ownerVisitor, { playing: true });
  clock.advance(7_900);
  let s = rooms.state(roomId, ownerVisitor);
  assert.equal(s.playing, true);
  assert.equal(s.position, 7.9);

  // advance past the 8s listener TTL without polling: prune pauses playback
  clock.advance(8_100);
  s = rooms.state(roomId, ownerVisitor);
  assert.equal(s.playing, false);
  assert.equal(s.position, 16);

  // progress no longer advances while nobody was listening
  clock.advance(10_000);
  s = rooms.state(roomId, ownerVisitor);
  assert.equal(s.playing, false);
  assert.equal(s.position, 16);
  const stored = db.prepare('SELECT position FROM history WHERE id = ?').get(rooms.get(roomId).historyId);
  assert.equal(stored.position, 16);
});

test('authenticated listener join writes membership only once', (t) => {
  withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const originalPrepare = db.prepare.bind(db);
  let writes = 0;
  db.prepare = (sql) => {
    const stmt = originalPrepare(sql);
    const originalRun = stmt.run.bind(stmt);
    stmt.run = (...args) => {
      const out = originalRun(...args);
      if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) writes += 1;
      return out;
    };
    return stmt;
  };

  const roomId = rooms.create(OWNER, BOOK, 'tok-writes');
  writes = 0;
  rooms.state(roomId, memberVisitor);
  assert.equal(writes, 1);
  writes = 0;
  rooms.state(roomId, memberVisitor);
  rooms.state(roomId, memberVisitor);
  assert.equal(writes, 0);
  rooms.state(roomId, anonVisitor);
  assert.equal(writes, 0);
  // re-joins after listener pruning still do not rewrite the existing membership
  rooms.state(roomId, ownerVisitor);
  rooms.close();
});

test('history ordering latest first and resume moves entry to top', (t) => {
  const clock = withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const r1 = rooms.create(OWNER, BOOK, 't1');
  clock.advance(1000);
  const r2 = rooms.create(OWNER, BOOK2, 't2');
  let h = rooms.history(OWNER);
  assert.equal(h.length, 2);
  assert.deepEqual(h.map((x) => x.bookId), ['b2', 'b1']);
  assert.equal(h[0].roomId, r2);
  assert.equal(h[1].roomId, r1);

  const h1 = h[1].id;
  rooms.end(r2, ownerVisitor);
  rooms.end(r1, ownerVisitor);
  clock.advance(1000);
  rooms.create(OWNER, BOOK, 't3', h1);
  h = rooms.history(OWNER);
  assert.equal(h[0].id, h1);
  assert.equal(h[0].bookId, 'b1');
});

test('end expiry and close checkpoint persist position; close clears timer', (t) => {
  const clock = withClock(t);
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const roomId = rooms.create(OWNER, BOOK, 'tok-close');
  const closeSignal = rooms.get(roomId).mediaController.signal;
  assert.equal(closeSignal.aborted, false);
  const stateWithoutInternal = rooms.state(roomId, ownerVisitor, { playing: true });
  assert.ok(!('mediaController' in stateWithoutInternal));
  assert.ok(!('signal' in stateWithoutInternal));
  clock.advance(7_500);
  // end checkpoints even without waiting for 10s timer
  rooms.end(roomId, ownerVisitor);
  assert.equal(closeSignal.aborted, true);
  let row = db.prepare('SELECT position, duration FROM history WHERE room_id = ?').get(roomId);
  assert.equal(row.position, 7.5);
  assert.equal(row.duration, 100);
  assert.equal(rooms.history(OWNER)[0].position, 7.5);
  assert.equal(rooms.history(OWNER)[0].roomId, null);

  const roomId2 = rooms.create(OWNER, BOOK, 'tok-close-2', rooms.history(OWNER)[0].id);
  const signal2 = rooms.get(roomId2).mediaController.signal;
  rooms.state(roomId2, ownerVisitor, { playing: true });
  clock.advance(2_000);
  rooms.close();
  assert.equal(signal2.aborted, true);
  row = db.prepare('SELECT position FROM history WHERE room_id = ?').get(roomId2);
  assert.equal(row.position, 9.5);
  assertThrowsStatus(() => rooms.get(roomId2), 404);
  assert.equal(rooms.history(OWNER)[0].roomId, null);
});

test('interval checkpoint every 10 seconds', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const db = makeDb();
  const rooms = new Rooms(db);
  t.after(() => rooms.close());

  const roomId = rooms.create(OWNER, BOOK, 'tok-int');
  rooms.state(roomId, ownerVisitor, { playing: true });
  for (let i = 0; i < 12; i += 1) {
    t.mock.timers.tick(1_000);
    // keep the listener fresh so the 8s auto-pause does not trigger
    rooms.state(roomId, ownerVisitor);
  }
  const row = db.prepare('SELECT position FROM history WHERE id = ?').get(rooms.get(roomId).historyId);
  assert.ok(row.position >= 10, `expected checkpointed position >= 10, got ${row.position}`);
  assert.equal(rooms.state(roomId, ownerVisitor).playing, true);
});
