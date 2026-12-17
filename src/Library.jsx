import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, Headphones, Play, Radio, RotateCw, Search, X } from 'lucide-react';
import { api } from './api.js';
import { navigate } from './router.jsx';
import { formatDuration, formatTime, greeting } from './format.js';
import Header from './Header.jsx';
import Illustration from './Illustration.jsx';
import { Alert, Button, Cover, Spinner } from './ui.jsx';

const INITIAL_VISIBLE = 20;
const REVEAL_CHUNK = 40;
const MAX_PAGES = 500;
const countFmt = new Intl.NumberFormat();

export default function Library({ me, onRefresh, onSignOut }) {
  // items: deduped books received so far; loading: a page request is in flight;
  // done: the server reported no further pages; error: last page failed.
  const [books, setBooks] = useState({ items: [], loading: true, done: false, error: null });
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(INITIAL_VISIBLE);
  const [busyKey, setBusyKey] = useState(null);
  const [actionError, setActionError] = useState('');

  const runRef = useRef(0);
  const abortRef = useRef(null);
  const seenRef = useRef(new Set());
  const cursorRef = useRef('start');
  const sentinelRef = useRef(null);

  // Fetch pages one after another starting at the saved cursor. A newer run
  // (retry, remount) or unmount invalidates older ones via runRef + abort.
  const loadBooks = useCallback(async ({ reset = false } = {}) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const run = ++runRef.current;
    if (reset) {
      seenRef.current = new Set();
      cursorRef.current = 'start';
      setBooks({ items: [], loading: true, done: false, error: null });
    } else {
      setBooks((b) => ({ ...b, loading: true, error: null }));
    }

    let cursor = cursorRef.current;
    const visited = new Set();
    try {
      for (let page = 0; cursor && page < MAX_PAGES; page += 1) {
        visited.add(cursor);
        const data = await api(`/api/books?cursor=${encodeURIComponent(cursor)}`, { signal: controller.signal });
        if (run !== runRef.current) return;
        const fresh = [];
        for (const b of Array.isArray(data?.books) ? data.books : []) {
          if (!b || b.id == null) continue;
          const id = String(b.id);
          if (seenRef.current.has(id)) continue;
          seenRef.current.add(id);
          fresh.push(b);
        }
        const raw = data?.nextCursor;
        const next = typeof raw === 'string' && raw && !visited.has(raw) ? raw : null;
        cursorRef.current = next;
        cursor = next;
        setBooks((b) => ({
          items: fresh.length ? b.items.concat(fresh) : b.items,
          loading: next !== null,
          done: next === null,
          error: null,
        }));
      }
      if (cursor && run === runRef.current) {
        // Page cap reached: stop rather than loop forever on a misbehaving cursor.
        setBooks((b) => ({ ...b, loading: false, done: true }));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || run !== runRef.current) return;
      // Keep everything received so far; Retry resumes from the failed cursor.
      setBooks((b) => ({ ...b, loading: false, error: err?.message || 'Something went wrong.' }));
    }
  }, []);

  useEffect(() => {
    document.title = 'Library · Listening For Group';
    loadBooks({ reset: true });
    onRefresh();
    return () => {
      runRef.current += 1;
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return books.items;
    const terms = q.split(/\s+/);
    return books.items.filter((b) => {
      const hay = `${b.title} ${b.author}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [books.items, query]);

  const normalizedQuery = query.trim().toLowerCase();
  useEffect(() => {
    setVisible(INITIAL_VISIBLE);
  }, [normalizedQuery]);

  const shown = filtered.length > visible ? filtered.slice(0, visible) : filtered;
  const hiddenCount = filtered.length - shown.length;
  const revealMore = useCallback(() => setVisible((v) => v + REVEAL_CHUNK), []);

  // Reveal the next chunk as the end of the grid nears. The observer is rebuilt
  // after each reveal so a sentinel that is still on screen keeps paging.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || hiddenCount <= 0 || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) revealMore();
      },
      { rootMargin: '0px 0px 600px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible, hiddenCount, revealMore]);

  const total = books.items.length;
  const incomplete = !books.done;
  const initialLoading = books.loading && total === 0;
  const loadedLabel = `${countFmt.format(total)} ${total === 1 ? 'book' : 'books'}`;

  const createRoom = async (key, body) => {
    setBusyKey(key);
    setActionError('');
    try {
      const data = await api('/api/rooms', { method: 'POST', body });
      navigate(`/room/${encodeURIComponent(data.roomId)}`);
    } catch (err) {
      setActionError(err.message);
      setBusyKey(null);
    }
  };

  const history = me.history || [];
  const firstName = (me.user?.name || '').split(/\s+/)[0];

  return (
    <div className="app-shell">
      <Header user={me.user} onSignOut={onSignOut} />
      <main className="page">
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow">
              <Headphones size={15} aria-hidden="true" /> Your listening table
            </p>
            <h1 className="hero-title">
              {greeting()}, {firstName}.
            </h1>
            <p className="hero-text">
              Pick a book to open a room, then share the link. Everyone stays on the same sentence &mdash; play, pause and
              chapter jumps travel to the whole group.
            </p>
          </div>
          <div className="hero-art" aria-hidden="true">
            <Illustration className="hero-art-svg" preserve="xMidYMid slice" />
          </div>
        </section>

        {actionError && (
          <Alert action={<button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setActionError('')}><X size={16} /></button>}>
            {actionError}
          </Alert>
        )}

        <section className="section" aria-labelledby="history-h">
          <div className="section-head">
            <h2 id="history-h" className="section-title">Continue listening</h2>
            {history.length > 0 && <span className="section-count">{history.length}</span>}
          </div>
          {history.length === 0 ? (
            <div className="empty">
              <BookOpen size={20} aria-hidden="true" />
              <p>Books you listen to will appear here so you can pick up right where the group left off.</p>
            </div>
          ) : (
            <ul className="history-list">
              {history.map((h) => {
                const pct = h.duration > 0 ? Math.min(100, (h.position / h.duration) * 100) : 0;
                const left = Math.max(0, (h.duration || 0) - (h.position || 0));
                const active = !!h.roomId;
                return (
                  <li key={h.id} className={`history-item ${active ? 'is-active' : ''}`}>
                    <Cover src={`/api/cover/${encodeURIComponent(h.bookId)}`} title={h.title} className="history-cover" />
                    <div className="history-info">
                      <div className="history-titles">
                        <h3 className="history-title">{h.title}</h3>
                        <p className="history-author">{h.author}</p>
                      </div>
                      <div className="progress" role="progressbar" aria-label={`Progress in ${h.title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
                        <span style={{ width: `${pct}%` }} />
                      </div>
                      <p className="history-meta">
                        {active && (
                          <span className="live-badge">
                            <span className="live-dot" aria-hidden="true" /> Room open
                          </span>
                        )}
                        <span>
                          {formatTime(h.position)} of {formatTime(h.duration)} &middot; {formatDuration(left)} left
                        </span>
                      </p>
                    </div>
                    <div className="history-actions">
                      {active ? (
                        <Button
                          size="sm"
                          icon={Radio}
                          disabled={busyKey !== null}
                          onClick={() => navigate(`/room/${encodeURIComponent(h.roomId)}`)}
                        >
                          Join room
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          icon={Play}
                          loading={busyKey === `h-${h.id}`}
                          disabled={busyKey !== null && busyKey !== `h-${h.id}`}
                          onClick={() => createRoom(`h-${h.id}`, { historyId: h.id })}
                        >
                          Resume
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="section" aria-labelledby="library-h">
          <div className="section-head section-head-wrap">
            <div className="section-head-left">
              <h2 id="library-h" className="section-title">Library</h2>
              {total > 0 && <span className="section-count">{countFmt.format(total)}</span>}
              {books.loading && total > 0 && (
                <span className="load-status">
                  <Spinner size={14} />
                  Loading more&hellip;
                </span>
              )}
            </div>
            <div className="search">
              <Search className="input-icon" size={17} aria-hidden="true" />
              <input
                type="search"
                className="input"
                placeholder="Search titles or authors"
                aria-label="Search the library"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>

          <p className="sr-only" role="status" aria-live="polite">
            {initialLoading ? 'Loading the library' : books.done ? `Library loaded, ${loadedLabel}` : ''}
          </p>

          {initialLoading && (
            <div className="book-grid" aria-busy="true" aria-label="Loading books">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="book-card skeleton-card">
                  <div className="skeleton skeleton-cover" />
                  <div className="skeleton skeleton-line" />
                  <div className="skeleton skeleton-line short" />
                </div>
              ))}
            </div>
          )}

          {books.error && (
            <Alert
              action={
                <Button size="sm" variant="outline" icon={RotateCw} onClick={() => loadBooks()}>
                  Retry
                </Button>
              }
            >
              {total > 0 ? (
                <>
                  Only part of the library loaded ({loadedLabel}). {books.error}
                </>
              ) : (
                <>Couldn&rsquo;t load the library. {books.error}</>
              )}
            </Alert>
          )}

          {normalizedQuery && incomplete && total > 0 && (
            <p className="search-note">
              {books.loading && <Spinner size={14} />}
              {books.loading
                ? `Searching the ${loadedLabel} loaded so far. Results will grow as the rest of the library arrives.`
                : `Searching only the ${loadedLabel} that loaded. Retry to search the full library.`}
            </p>
          )}

          {books.done && !books.error && total === 0 && (
            <div className="empty">
              <BookOpen size={20} aria-hidden="true" />
              <p>The library is empty for now. Once books are added they&rsquo;ll show up here.</p>
            </div>
          )}

          {total > 0 && filtered.length === 0 && (
            <div className="empty">
              <Search size={20} aria-hidden="true" />
              <p>
                No books {incomplete ? 'loaded so far ' : ''}match &ldquo;{query.trim()}&rdquo;.{' '}
                <button type="button" className="text-link" onClick={() => setQuery('')}>Clear search</button>
              </p>
            </div>
          )}

          {filtered.length > 0 && (
            <ul className="book-grid">
              {shown.map((b) => {
                const key = `b-${b.id}`;
                return (
                  <li key={b.id} className="book-card">
                    <div className="book-cover-wrap">
                      <Cover src={`/api/cover/${encodeURIComponent(b.id)}`} title={b.title} className="book-cover" />
                      <span className="book-duration">{formatDuration(b.duration)}</span>
                    </div>
                    <div className="book-info">
                      <h3 className="book-title" title={b.title}>{b.title}</h3>
                      <p className="book-author">{b.author}</p>
                    </div>
                    <Button
                      size="sm"
                      variant="soft"
                      icon={Radio}
                      className="btn-block"
                      loading={busyKey === key}
                      disabled={busyKey !== null && busyKey !== key}
                      onClick={() => createRoom(key, { bookId: b.id })}
                      aria-label={`Start a listening room for ${b.title}`}
                    >
                      {busyKey === key ? 'Opening room…' : 'Start room'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}

          {hiddenCount > 0 && (
            <div className="grid-more">
              <div ref={sentinelRef} className="grid-sentinel" aria-hidden="true" />
              <p className="grid-more-text">
                Showing {countFmt.format(shown.length)} of {countFmt.format(filtered.length)}
                {incomplete ? ' loaded so far' : ''}
              </p>
              <Button variant="outline" size="sm" icon={ChevronDown} onClick={revealMore}>
                Show more
              </Button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
