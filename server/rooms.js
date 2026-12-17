import { randomUUID } from 'node:crypto';

const CHECKPOINT_MS = 10_000;
const LISTENER_TTL_MS = 8_000;
const IDLE_TTL_MS = 30 * 60 * 1000;
const TICK_MS = 1_000;

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw fail(400, `${label} must be an object`);
  }
}

function normalizeBook(book) {
  assertObject(book, 'book');
  if (typeof book.id !== 'string' || !book.id) {
    throw fail(400, 'book.id is required');
  }
  if (!Number.isFinite(book.duration) || book.duration <= 0) {
    throw fail(400, 'book.duration must be a positive finite number');
  }
  const tracks = Array.isArray(book.tracks) ? book.tracks : [];
  const chapters = Array.isArray(book.chapters) ? book.chapters : [];
  return {
    id: book.id,
    title: typeof book.title === 'string' ? book.title : '',
    author: typeof book.author === 'string' ? book.author : '',
    duration: book.duration,
    tracks: tracks.map((t) => {
      assertObject(t, 'track');
      return { start: Number(t.start) || 0, duration: Number(t.duration) || 0, ino: t.ino };
    }),
    chapters: chapters.map((c) => {
      assertObject(c, 'chapter');
      return {
        title: typeof c.title === 'string' ? c.title : '',
        start: Number(c.start) || 0,
        end: Number(c.end) || 0,
      };
    }),
  };
}

function normalizeUser(user) {
  assertObject(user, 'user');
  if (typeof user.id !== 'string' || !user.id) {
    throw fail(400, 'user.id is required');
  }
  return { id: user.id, name: typeof user.name === 'string' ? user.name : '' };
}

function normalizeVisitor(visitor) {  if (!visitor || typeof visitor !== 'object') {
    return { sid: null, name: '', user: null };
  }
  let user = null;
  if (visitor.user && typeof visitor.user === 'object' && typeof visitor.user.id === 'string' && visitor.user.id) {
    user = {
      id: visitor.user.id,
      name: typeof visitor.user.name === 'string' ? visitor.user.name : '',
    };
  }
  return {
    sid: visitor.sid == null ? null : String(visitor.sid),
    name: typeof visitor.name === 'string' ? visitor.name : (user ? user.name : ''),
    user,
  };
}

export class Rooms {
  constructor(db) {
    if (!db) throw fail(500, 'database is required');
    this.db = db;
    this.rooms = new Map();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS history (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        duration REAL NOT NULL,
        position REAL NOT NULL,
        room_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memberships (
        history_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        owner INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (history_id, user_id)
      );
    `);
  }

  sync(room, now) {
    const before = room.playing;
    if (!room.playing) {
      return { position: room.position, pausedAtEnd: false };
    }
    const elapsed = Math.max(0, now - room.anchor) / 1000;
    let pos = room.position + elapsed * room.rate;
    let pausedAtEnd = false;
    if (pos >= room.book.duration) {
      pos = room.book.duration;
      room.playing = false;
      pausedAtEnd = true;
    }
    room.position = pos;
    room.anchor = now;
    if (!Number.isFinite(room.position) || room.position < 0) room.position = 0;
    if (room.position > room.book.duration) room.position = room.book.duration;
    return { position: room.position, pausedAtEnd: pausedAtEnd && before };
  }

  pruneListeners(room, now) {
    let removed = false;
    for (const [key, entry] of room.listeners) {
      if (now - entry.lastSeen >= LISTENER_TTL_MS) {
        room.listeners.delete(key);
        removed = true;
      }
    }
    if (removed && room.listeners.size === 0 && room.hadListeners && room.playing) {
      this.sync(room, now);
      room.playing = false;
      room.anchor = now;
      this.checkpoint(room, now);
    }
  }

  checkpoint(room, now) {
    this.sync(room, now);
    this.db
      .prepare('UPDATE history SET position = ?, duration = ? WHERE id = ?')
      .run(room.position, room.book.duration, room.historyId);
    room.lastCheckpoint = now;
  }

  expireRoom(room, now) {
    if (!this.rooms.has(room.id)) return;
    this.checkpoint(room, now);
    if (room.timer) {
      clearInterval(room.timer);
      room.timer = null;
    }
    room.mediaController.abort();
    this.rooms.delete(room.id);
  }

  expireIdle(now) {
    for (const room of [...this.rooms.values()]) {
      if (now - room.lastPoll >= IDLE_TTL_MS) this.expireRoom(room, now);
    }
  }

  tick(room) {
    const now = Date.now();
    if (!this.rooms.has(room.id)) return;
    if (now - room.lastPoll >= IDLE_TTL_MS) {
      this.expireRoom(room, now);
      return;
    }
    this.pruneListeners(room, now);
    const { pausedAtEnd } = this.sync(room, now);
    if (pausedAtEnd || now - room.lastCheckpoint >= CHECKPOINT_MS) {
      this.checkpoint(room, now);
    }
  }

  create(user, book, token, historyId) {
    const u = normalizeUser(user);
    const b = normalizeBook(book);
    if (typeof token === 'string') {
      if (!token) throw fail(400, 'token is required');
    } else if (!token || typeof token !== 'object') {
      throw fail(400, 'token must be a string or object');
    }
    const now = Date.now();
    this.expireIdle(now);

    let history;
    let resumed = false;
    if (historyId !== undefined && historyId !== null) {
      if (typeof historyId !== 'string' || !historyId) throw fail(400, 'historyId must be a string');
      history = this.db.prepare('SELECT * FROM history WHERE id = ?').get(historyId);
      if (!history) throw fail(404, 'history not found');
      const membership = this.db
        .prepare('SELECT * FROM memberships WHERE history_id = ? AND user_id = ?')
        .get(history.id, u.id);
      if (!membership) throw fail(403, 'not a participant');
      if (history.book_id !== b.id) throw fail(409, 'history belongs to a different book');
      if (history.room_id && this.rooms.has(history.room_id)) throw fail(409, 'history is still active');
      resumed = true;
    }

    const roomId = randomUUID();
    const id = resumed ? history.id : randomUUID();

    if (resumed) {
      const restored = Math.min(Math.max(history.position, 0), b.duration);
      this.db
        .prepare(`
          UPDATE history
          SET book_id = ?, title = ?, author = ?, duration = ?, position = ?, room_id = ?, created_at = ?
          WHERE id = ?
        `)
        .run(b.id, b.title, b.author, b.duration, restored, roomId, now, id);
      this.db
        .prepare('UPDATE memberships SET name = ? WHERE history_id = ? AND user_id = ?')
        .run(u.name, id, u.id);
      this.db
        .prepare('UPDATE memberships SET owner = CASE WHEN user_id = ? THEN 1 ELSE 0 END WHERE history_id = ?')
        .run(u.id, id);
    } else {
      this.db
        .prepare(`
          INSERT INTO history (id, book_id, title, author, duration, position, room_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(id, b.id, b.title, b.author, b.duration, 0, roomId, now);
      this.db
        .prepare(`
          INSERT INTO memberships (history_id, user_id, name, owner)
          VALUES (?, ?, ?, 1)
          ON CONFLICT(history_id, user_id) DO UPDATE SET name = excluded.name, owner = 1
        `)
        .run(id, u.id, u.name);
    }

    const ownerId = u.id;
    const position = resumed ? Math.min(Math.max(history.position, 0), b.duration) : 0;
    const members = new Set(
      this.db.prepare('SELECT user_id FROM memberships WHERE history_id = ?').all(id).map((r) => r.user_id),
    );

    const room = {
      id: roomId,
      historyId: id,
      book: b,
      token,
      ownerId,
      position,
      anchor: now,
      playing: false,
      rate: 1,
      guestControl: false,
      listeners: new Map(),
      hadListeners: false,
      members,
      mediaController: new AbortController(),
      createdAt: now,
      lastPoll: now,
      lastCheckpoint: now,
      timer: null,
    };
    room.timer = setInterval(() => this.tick(room), TICK_MS);
    if (typeof room.timer.unref === 'function') room.timer.unref();
    this.rooms.set(roomId, room);
    return roomId;
  }

  get(roomId) {
    const now = Date.now();
    this.expireIdle(now);
    const room = this.rooms.get(roomId);
    if (!room) throw fail(404, 'room not found');
    this.pruneListeners(room, now);
    const { pausedAtEnd } = this.sync(room, now);
    if (pausedAtEnd) this.checkpoint(room, now);
    return room;
  }

  history(user) {
    const u = normalizeUser(user);
    const now = Date.now();
    this.expireIdle(now);
    const rows = this.db
      .prepare(`
        SELECT h.* FROM history h
        JOIN memberships m ON m.history_id = h.id
        WHERE m.user_id = ?
        ORDER BY h.created_at DESC, h.rowid DESC
      `)
      .all(u.id);
    return rows.map((row) => {
      const active = this.rooms.get(row.room_id);
      let position = row.position;
      if (active && active.historyId === row.id) {
        this.pruneListeners(active, now);
        const { pausedAtEnd } = this.sync(active, now);
        if (pausedAtEnd) this.checkpoint(active, now);
        position = active.position;
      }
      return {
        id: row.id,
        title: row.title,
        author: row.author,
        position,
        duration: row.duration,
        roomId: active && active.historyId === row.id ? active.id : null,
        bookId: row.book_id,
      };
    });
  }

  recordMembership(room, visitor, now) {
    if (!visitor.user) return;
    if (room.members.has(visitor.user.id)) return;
    this.db
      .prepare(`
        INSERT INTO memberships (history_id, user_id, name, owner)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(history_id, user_id) DO UPDATE SET name = excluded.name
      `)
      .run(
        room.historyId,
        visitor.user.id,
        visitor.user.name || visitor.name || '',
        visitor.user.id === room.ownerId ? 1 : 0,
      );
    room.members.add(visitor.user.id);
  }

  state(roomId, rawVisitor, patch) {
    const now = Date.now();
    this.expireIdle(now);
    const room = this.rooms.get(roomId);
    if (!room) throw fail(404, 'room not found');
    const visitor = normalizeVisitor(rawVisitor);
    room.lastPoll = now;

    const synced = this.sync(room, now);
    if (synced.pausedAtEnd) this.checkpoint(room, now);

    this.pruneListeners(room, now);
    const isOwner = Boolean(visitor.user && visitor.user.id === room.ownerId);
    const key = visitor.sid !== null
      ? `sid:${visitor.sid}`
      : visitor.user
        ? `user:${visitor.user.id}`
        : 'anon';
    room.listeners.set(key, {
      name: visitor.name || (visitor.user ? visitor.user.name : '') || '',
      owner: isOwner,
      lastSeen: now,
    });
    room.hadListeners = true;
    this.recordMembership(room, visitor, now);

    if (patch !== undefined) {
      assertObject(patch, 'patch');
      const canControl = isOwner || room.guestControl;
      const keys = Object.keys(patch);
      for (const k of keys) {
        if (!['guestControl', 'playing', 'position', 'rate'].includes(k)) {
          throw fail(400, `unknown patch field: ${k}`);
        }
      }
      if ('guestControl' in patch) {
        if (typeof patch.guestControl !== 'boolean') throw fail(400, 'guestControl must be boolean');
        if (!isOwner) throw fail(403, 'only the owner may change guestControl');
      }
      if ('playing' in patch) {
        if (typeof patch.playing !== 'boolean') throw fail(400, 'playing must be boolean');
        if (!canControl) throw fail(403, 'not allowed to control playback');
      }
      if ('position' in patch) {
        if (typeof patch.position !== 'number' || !Number.isFinite(patch.position)) {
          throw fail(400, 'position must be a finite number');
        }
        if (!canControl) throw fail(403, 'not allowed to control playback');
      }
      if ('rate' in patch) {
        if (typeof patch.rate !== 'number' || !Number.isFinite(patch.rate)) {
          throw fail(400, 'rate must be a finite number');
        }
        if (patch.rate < 0.5 || patch.rate > 3) throw fail(400, 'rate must be between 0.5 and 3');
        if (!canControl) throw fail(403, 'not allowed to control playback');
      }

      if ('guestControl' in patch) room.guestControl = patch.guestControl;
      if ('rate' in patch) {
        this.sync(room, now);
        room.rate = patch.rate;
        room.anchor = now;
      }
      if ('position' in patch) {
        const clamped = Math.min(Math.max(patch.position, 0), room.book.duration);
        room.position = clamped;
        room.anchor = now;
        if (clamped >= room.book.duration) room.playing = false;
      }
      if ('playing' in patch) {
        if (patch.playing) {
          this.sync(room, now);
          if (room.position >= room.book.duration) room.position = 0;
          room.playing = true;
          room.anchor = now;
        } else {
          this.sync(room, now);
          room.playing = false;
          room.anchor = now;
        }
      }
      this.checkpoint(room, now);
    }

    const after = this.sync(room, now);
    if (after.pausedAtEnd) this.checkpoint(room, now);
    const finalOwner = Boolean(visitor.user && visitor.user.id === room.ownerId);
    const finalCanControl = finalOwner || room.guestControl;
    return {
      title: room.book.title,
      author: room.book.author,
      duration: room.book.duration,
      position: room.position,
      playing: room.playing,
      rate: room.rate,
      guestControl: room.guestControl,
      isOwner: finalOwner,
      canControl: finalCanControl,
      listeners: [...room.listeners.values()].map((l) => ({ name: l.name, owner: l.owner })),
      name: visitor.name || (visitor.user ? visitor.user.name : '') || '',
      tracks: room.book.tracks.map((t) => ({ start: t.start, duration: t.duration })),
      chapters: room.book.chapters.map((c) => ({ title: c.title, start: c.start, end: c.end })),
    };
  }

  end(roomId, rawVisitor) {
    const now = Date.now();
    this.expireIdle(now);
    const room = this.rooms.get(roomId);
    if (!room) throw fail(404, 'room not found');
    const visitor = normalizeVisitor(rawVisitor);
    if (!visitor.user || visitor.user.id !== room.ownerId) {
      throw fail(403, 'only the owner may end the room');
    }
    this.expireRoom(room, now);
  }

  close() {
    const now = Date.now();
    for (const room of [...this.rooms.values()]) {
      this.expireRoom(room, now);
    }
  }
}
