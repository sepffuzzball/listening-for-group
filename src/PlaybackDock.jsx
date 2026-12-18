import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Gauge, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react';
import { clamp, findChapterIndex, findTrackIndex, formatTime } from './format.js';
import { Cover } from './ui.jsx';
import './dock.css';

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

function formatRate(r) {
  return `${Number(r).toFixed(2).replace(/\.?0+$/, '')}×`;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);

/**
 * The span the "segment" slider works inside: the active chapter, or - when the
 * book has no chapters or the position sits in a gap between them - the active
 * track. Returns kind 'book' when the only sensible span is the whole book.
 */
export function segmentAt(room, pos) {
  const total = Math.max(0, num(room?.duration) || 0);
  const chapters = room?.chapters || [];
  const ci = findChapterIndex(chapters, pos);
  if (ci >= 0) {
    const c = chapters[ci];
    const start = num(c.start);
    const nextStart = ci < chapters.length - 1 ? num(chapters[ci + 1].start) : total;
    let end = num(c.end);
    if (!(end > start)) end = nextStart;
    end = Math.min(end, total || end);
    if (Number.isFinite(start) && end > start && pos >= start && (pos < end || (ci === chapters.length - 1 && pos <= end))) {
      return { kind: 'chapter', index: ci, count: chapters.length, title: c.title || `Chapter ${ci + 1}`, start, end };
    }
  }
  const tracks = room?.tracks || [];
  if (tracks.length > 1) {
    const ti = findTrackIndex(tracks, pos);
    const t = tracks[ti];
    const start = num(t.start);
    const end = Math.min(start + (num(t.duration) || 0), total || Infinity);
    if (Number.isFinite(start) && end > start) {
      return { kind: 'track', index: ti, count: tracks.length, title: `Track ${ti + 1}`, start, end };
    }
  }
  return { kind: 'book', index: 0, count: 1, title: 'Whole book', start: 0, end: total };
}

function DockRange({ id, label, valueText, min = 0, max, value, disabled, title, tone, ticks, handlers }) {
  const span = Math.max(max - min, 1);
  const pct = clamp(((value - min) / span) * 100, 0, 100);
  return (
    <div className={`dock-range-track dock-range-${tone}`} style={{ '--pct': `${pct}%` }}>
      {ticks?.map((t) => (
        <span key={t} className="dock-range-tick" style={{ left: `${t}%` }} aria-hidden="true" />
      ))}
      <input
        id={id}
        type="range"
        className="dock-range"
        min={min}
        max={Math.max(max, min + 1)}
        step={1}
        value={clamp(value, min, Math.max(max, min + 1))}
        disabled={disabled}
        title={title}
        aria-label={label}
        aria-valuetext={valueText}
        {...handlers}
      />
    </div>
  );
}

export default function PlaybackDock({ room, roomPath, position, send, seekTo, togglePlay, prevChapter, nextChapter, skip, muted, setMuted }) {
  const dockRef = useRef(null);
  const [drag, setDragState] = useState(null); // { kind: 'book'|'segment', abs, start, end, segment, src }
  const dragRef = useRef(null);
  const suppressRef = useRef(false); // ignore input until the pointer is released after a cancel
  const pointerRef = useRef(false);

  const canControl = !!room?.canControl;
  const canControlRef = useRef(canControl);
  canControlRef.current = canControl;
  const seekRef = useRef(seekTo);
  seekRef.current = seekTo;

  const hasRoom = !!room;
  const total = Math.max(0, Number(room?.duration) || 0);
  const live = clamp(Number(position) || 0, 0, total || Infinity);
  const shown = drag ? drag.abs : live;

  const setDrag = useCallback((d) => {
    dragRef.current = d;
    setDragState(d);
  }, []);

  const cancel = useCallback(() => {
    if (!dragRef.current) return;
    if (pointerRef.current) suppressRef.current = true;
    setDrag(null);
  }, [setDrag]);

  const commit = useCallback(() => {
    const d = dragRef.current;
    if (!d) return;
    setDrag(null); // clear first: every later commit trigger becomes a no-op
    if (!canControlRef.current) return;
    seekRef.current(clamp(d.abs, d.start, d.end));
  }, [setDrag]);

  // Live chapter context (for transport state) and the one used for display.
  const liveSegment = segmentAt(room, live);
  // While dragging the segment slider, show the segment captured at drag start (re-evaluating at
  // its start boundary can land in a gap or the previous track and mislabel it).
  const shownSegment = drag?.kind === 'segment' && drag.segment ? drag.segment : segmentAt(room, shown);

  const update = (kind, raw) => {
    if (!canControlRef.current || suppressRef.current) return;
    const cur = dragRef.current;
    let start;
    let end;
    let segment = null;
    if (cur && cur.kind === kind) {
      ({ start, end, segment } = cur); // bounds and segment stay frozen for the whole gesture
    } else if (kind === 'book') {
      start = 0;
      end = total;
    } else {
      segment = liveSegment;
      start = segment.start;
      end = segment.end;
    }
    const v = Number(raw);
    const abs = clamp(kind === 'book' ? v : start + v, start, end);
    setDrag({ kind, abs, start, end, segment, src: pointerRef.current ? 'pointer' : 'key' });
  };

  // Revoked control mid-gesture: drop the preview without sending.
  useEffect(() => {
    if (!canControl && dragRef.current) {
      suppressRef.current = pointerRef.current;
      setDrag(null);
    }
  }, [canControl, setDrag]);

  // Pointer released or cancelled anywhere (outside the thumb, off-screen, etc.).
  useEffect(() => {
    const up = () => {
      const wasPointer = pointerRef.current;
      pointerRef.current = false;
      suppressRef.current = false;
      if (wasPointer && dragRef.current?.src === 'pointer') commit();
    };
    const abort = () => {
      if (dragRef.current?.src === 'pointer') setDrag(null);
      pointerRef.current = false;
      suppressRef.current = false;
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('touchend', up);
    window.addEventListener('pointercancel', abort);
    window.addEventListener('touchcancel', abort);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('touchend', up);
      window.removeEventListener('pointercancel', abort);
      window.removeEventListener('touchcancel', abort);
    };
  }, [commit, setDrag]);

  const handlersFor = (kind) => ({
    onPointerDown: () => {
      pointerRef.current = true;
      suppressRef.current = false;
    },
    onTouchStart: () => {
      pointerRef.current = true;
      suppressRef.current = false;
    },
    onChange: (e) => update(kind, e.target.value),
    onKeyDown: (e) => {
      if (e.key === 'Escape' && dragRef.current) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
        return;
      }
      pointerRef.current = false;
    },
    onKeyUp: (e) => {
      if (e.key !== 'Escape' && dragRef.current?.src === 'key') commit();
    },
    onBlur: commit,
  });

  // Keep page content clear of the fixed dock.
  useLayoutEffect(() => {
    const el = dockRef.current;
    const shell = el?.closest('.room-shell');
    if (!el || !shell) return undefined;
    const set = () => shell.style.setProperty('--dock-height', `${Math.ceil(el.getBoundingClientRect().height)}px`);
    set();
    shell.classList.add('has-dock');
    let ro;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(set);
      ro.observe(el);
    } else {
      window.addEventListener('resize', set);
    }
    return () => {
      if (ro) ro.disconnect();
      else window.removeEventListener('resize', set);
      shell.classList.remove('has-dock');
      shell.style.removeProperty('--dock-height');
    };
  }, [hasRoom]);

  if (!room) return null;

  const chapters = room.chapters || [];
  const liveChapterIdx = findChapterIndex(chapters, live);
  const disabledHint = canControl ? undefined : 'Ask the host for playback control';
  const rate = Number(room.rate) || 1;
  const rateOptions = RATES.includes(rate) ? RATES : [...RATES, rate].sort((a, b) => a - b);

  const seg = shownSegment;
  const segLen = Math.max(0, seg.end - seg.start);
  const segPos = clamp(shown - seg.start, 0, segLen);
  const showSegment = seg.kind !== 'book' && segLen > 0;
  const segName = seg.kind === 'track' ? 'Track' : 'Chapter';
  const bookPct = total > 0 ? Math.round((shown / total) * 100) : 0;
  const ticks =
    chapters.length > 1 && chapters.length <= 80 && total > 0
      ? chapters.slice(1).map((c) => clamp((Number(c.start) / total) * 100, 0, 100))
      : null;
  const previewing = !!drag;

  return (
    <section ref={dockRef} className={`playback-dock ${previewing ? 'is-previewing' : ''}`} aria-label="Playback">
      <div className="dock-main">
        <div className="dock-now">
          <Cover src={`${roomPath}/cover`} title={room.title} alt="" className="dock-cover" />
          <div className="dock-meta">
            <p className="dock-title" title={room.title}>{room.title}</p>
            <p className="dock-sub">
              {showSegment ? (
                <>
                  <span className="dock-sub-chapter" title={seg.title}>{seg.title}</span>
                  {room.author && <span className="dock-sub-author"> &middot; {room.author}</span>}
                </>
              ) : (
                <span className="dock-sub-chapter">{room.author}</span>
              )}
            </p>
          </div>
        </div>

        <div className="dock-transport" role="group" aria-label="Playback controls">
          <button
            type="button"
            className="dock-btn dock-btn-chapter"
            onClick={prevChapter}
            disabled={!canControl || !chapters.length}
            aria-label="Previous chapter"
            title={disabledHint || 'Previous chapter'}
          >
            <SkipBack size={18} aria-hidden="true" />
          </button>
          <button type="button" className="dock-btn dock-btn-skip" onClick={() => skip(-15)} disabled={!canControl} aria-label="Back 15 seconds" title={disabledHint || 'Back 15 seconds'}>
            <RotateCcw size={22} aria-hidden="true" />
            <span aria-hidden="true">15</span>
          </button>
          <button
            type="button"
            className="dock-play"
            onClick={togglePlay}
            disabled={!canControl}
            aria-label={room.playing ? 'Pause for everyone' : 'Play for everyone'}
            title={disabledHint}
          >
            {room.playing ? <Pause size={24} fill="currentColor" aria-hidden="true" /> : <Play size={24} fill="currentColor" className="dock-play-icon" aria-hidden="true" />}
          </button>
          <button type="button" className="dock-btn dock-btn-skip" onClick={() => skip(30)} disabled={!canControl} aria-label="Forward 30 seconds" title={disabledHint || 'Forward 30 seconds'}>
            <RotateCw size={22} aria-hidden="true" />
            <span aria-hidden="true">30</span>
          </button>
          <button
            type="button"
            className="dock-btn dock-btn-chapter"
            onClick={nextChapter}
            disabled={!canControl || liveChapterIdx < 0 || liveChapterIdx >= chapters.length - 1}
            aria-label="Next chapter"
            title={disabledHint || 'Next chapter'}
          >
            <SkipForward size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="dock-extra">
          <label className="dock-rate" title={disabledHint || 'Playback speed'}>
            <Gauge size={15} aria-hidden="true" />
            <span className="sr-only">Playback speed</span>
            <select value={rate} disabled={!canControl} onChange={(e) => send({ rate: Number(e.target.value) })}>
              {rateOptions.map((r) => (
                <option key={r} value={r}>{formatRate(r)}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={`dock-mute ${muted ? 'is-on' : ''}`}
            onClick={() => setMuted((m) => !m)}
            aria-pressed={muted}
            title={muted ? 'Muted on this device' : 'Mute for me'}
          >
            {muted ? <VolumeX size={17} aria-hidden="true" /> : <Volume2 size={17} aria-hidden="true" />}
            <span className="dock-mute-text">{muted ? 'Muted on this device' : 'Mute for me'}</span>
          </button>
        </div>
      </div>

      <div className="dock-sliders">
        {showSegment && (
          <div className="dock-row dock-row-segment">
            <div className="dock-row-head">
              <span className="dock-row-label">
                {segName}
                <span className="dock-row-count">
                  {seg.index + 1} of {seg.count}
                </span>
              </span>
              {seg.kind === 'chapter' && <span className="dock-row-title">{seg.title}</span>}
            </div>
            <span className="dock-time dock-time-start">{formatTime(segPos)}</span>
            <DockRange
              label={`Seek in ${segName.toLowerCase()}`}
              valueText={`${formatTime(segPos)} of ${formatTime(segLen)} in ${seg.title}`}
              max={segLen}
              value={segPos}
              disabled={!canControl}
              title={disabledHint}
              tone="segment"
              handlers={handlersFor('segment')}
            />
            <span className="dock-time dock-time-end">-{formatTime(segLen - segPos)}</span>
          </div>
        )}
        <div className="dock-row dock-row-book">
          <div className="dock-row-head">
            <span className="dock-row-label">
              Book
              <span className="dock-row-count">{bookPct}%</span>
            </span>
          </div>
          <span className="dock-time dock-time-start">{formatTime(shown)}</span>
          <DockRange
            label="Seek in book"
            valueText={`${formatTime(shown)} of ${formatTime(total)}`}
            max={total}
            value={shown}
            disabled={!canControl}
            title={disabledHint}
            tone="book"
            ticks={ticks}
            handlers={handlersFor('book')}
          />
          <span className="dock-time dock-time-end">-{formatTime(Math.max(0, total - shown))}</span>
        </div>
      </div>
      <p className="sr-only" aria-live="polite">
        {previewing ? 'Previewing a new position. Release to jump there for everyone, or press Escape to cancel.' : ''}
      </p>
    </section>
  );
}
