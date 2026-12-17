import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Headphones, Play, Radio, RotateCw, Search, X } from 'lucide-react';
import { api } from './api.js';
import { navigate } from './router.jsx';
import { formatDuration, formatTime, greeting } from './format.js';
import Header from './Header.jsx';
import Illustration from './Illustration.jsx';
import { Alert, Button, Cover } from './ui.jsx';

export default function Library({ me, onRefresh, onSignOut }) {
  const [books, setBooks] = useState({ status: 'loading', items: [], error: null });
  const [query, setQuery] = useState('');
  const [busyKey, setBusyKey] = useState(null);
  const [actionError, setActionError] = useState('');

  const loadBooks = async () => {
    setBooks((b) => ({ ...b, status: 'loading', error: null }));
    try {
      const data = await api('/api/books');
      setBooks({ status: 'ready', items: data?.books ?? [], error: null });
    } catch (err) {
      setBooks({ status: 'error', items: [], error: err.message });
    }
  };

  useEffect(() => {
    document.title = 'Library · Listening For Group';
    loadBooks();
    onRefresh();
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
              {books.status === 'ready' && <span className="section-count">{books.items.length}</span>}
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

          {books.status === 'loading' && (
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

          {books.status === 'error' && (
            <Alert action={<Button size="sm" variant="outline" icon={RotateCw} onClick={loadBooks}>Retry</Button>}>
              Couldn&rsquo;t load the library. {books.error}
            </Alert>
          )}

          {books.status === 'ready' && books.items.length === 0 && (
            <div className="empty">
              <BookOpen size={20} aria-hidden="true" />
              <p>The library is empty for now. Once books are added they&rsquo;ll show up here.</p>
            </div>
          )}

          {books.status === 'ready' && books.items.length > 0 && filtered.length === 0 && (
            <div className="empty">
              <Search size={20} aria-hidden="true" />
              <p>
                No books match &ldquo;{query.trim()}&rdquo;.{' '}
                <button type="button" className="text-link" onClick={() => setQuery('')}>Clear search</button>
              </p>
            </div>
          )}

          {books.status === 'ready' && filtered.length > 0 && (
            <ul className="book-grid">
              {filtered.map((b) => {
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
        </section>
      </main>
    </div>
  );
}
