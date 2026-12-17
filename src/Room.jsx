import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  Gauge,
  Hand,
  ListMusic,
  LogIn,
  Pause,
  Play,
  Radio,
  RotateCcw,
  RotateCw,
  Share2,
  SkipBack,
  SkipForward,
  Square,
  Unplug,
  Users,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import { api } from './api.js';
import { Link } from './router.jsx';
import { clamp, findChapterIndex, findTrackIndex, formatTime } from './format.js';
import Header from './Header.jsx';
import { SignInForm } from './SignIn.jsx';
import { Alert, Avatar, Button, Cover, Dialog, Spinner, Switch, Toast, useToast } from './ui.jsx';

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const HARD_SEEK_DRIFT = 1.0; // seconds - beyond this we jump
const NUDGE_DRIFT = 0.15; // seconds - beyond this we gently speed up / slow down
const NUDGE = 0.06;
const FATAL = new Set([400, 401, 403, 404, 410]);

function positionOf(snap, now = performance.now()) {
  if (!snap) return 0;
  const { data, at } = snap;
  let p = Number(data.position) || 0;
  if (data.playing) p += ((now - at) / 1000) * (Number(data.rate) || 1);
  const max = data.duration > 0 ? data.duration : Infinity;
  return clamp(p, 0, max);
}

function formatRate(r) {
  return `${Number(r).toFixed(2).replace(/\.?0+$/, '')}×`;
}

export default function Room({ roomId, me, onAuthChange, onSignOut }) {
  const [room, setRoom] = useState(null);
  const [fatal, setFatal] = useState(null);
  const [netError, setNetError] = useState(null);
  const [retryKey, setRetryKey] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const [muted, setMuted] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [audioIssue, setAudioIssue] = useState(false);
  const [drag, setDrag] = useState(null);
  const [signInOpen, setSignInOpen] = useState(false);
  const [endOpen, setEndOpen] = useState(false);
  const [ending, setEnding] = useState(false);
  const [copied, setCopied] = useState(false);
  const [toast, showToast] = useToast();
  const [, tick] = useReducer((x) => x + 1, 0);

  const snapRef = useRef(null);
  const seqRef = useRef(0);
  const appliedRef = useRef(0);
  const audioRef = useRef(null);
  const loadedIdxRef = useRef(-1);
  const blockedRef = useRef(false);
  const playPendingRef = useRef(false);
  const lastSeekRef = useRef(0);
  const audioRetryAtRef = useRef(0);
  const stoppedRef = useRef(false);
  const shareInputRef = useRef(null);

  const roomPath = `/api/rooms/${encodeURIComponent(roomId)}`;
  const shareUrl = `${window.location.origin}/room/${encodeURIComponent(roomId)}`;

  /* ---------- state application (ordered by request sequence) ---------- */
  const apply = useCallback((data, seq) => {
    if (!data || seq < appliedRef.current) return false;
    appliedRef.current = seq;
    snapRef.current = { data, at: performance.now() };
    setRoom(data);
    return true;
  }, []);

  const stopAudio = useCallback(() => {
    stoppedRef.current = true;
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute('src');
      a.load();
    }
    loadedIdxRef.current = -1;
  }, []);

  const handleFatal = useCallback(
    (err) => {
      stopAudio();
      setFatal({ status: err.status, message: err.message });
    },
    [stopAudio],
  );

  /* ---------- polling: one request in flight at a time ---------- */
  useEffect(() => {
    let stopped = false;
    let timer = null;
    const ctrl = new AbortController();
    stoppedRef.current = false;
    const poll = async () => {
      const seq = ++seqRef.current;
      try {
        const data = await api(roomPath, { signal: ctrl.signal });
        if (stopped) return;
        apply(data, seq);
        setNetError(null);
      } catch (err) {
        if (stopped || err.name === 'AbortError') return;
        if (FATAL.has(err.status)) {
          handleFatal(err);
          return;
        }
        setNetError(err.message);
      }
      if (!stopped) timer = setTimeout(poll, 1000);
    };
    poll();
    return () => {
      stopped = true;
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [roomPath, retryKey, apply, handleFatal]);

  /* ---------- audio engine ---------- */
  const tryPlay = useCallback(() => {
    const a = audioRef.current;
    if (!a || !a.src || playPendingRef.current || blockedRef.current) return;
    playPendingRef.current = true;
    let p;
    try {
      p = a.play();
    } catch {
      playPendingRef.current = false;
      return;
    }
    if (!p || typeof p.then !== 'function') {
      playPendingRef.current = false;
      return;
    }
    p.then(() => {
      playPendingRef.current = false;
      setBlocked(false);
    }).catch((err) => {
      playPendingRef.current = false;
      if (err && err.name === 'NotAllowedError') {
        blockedRef.current = true;
        setBlocked(true);
      }
    });
  }, []);

  const sync = useCallback(() => {
    const a = audioRef.current;
    const snap = snapRef.current;
    if (!a || !snap || stoppedRef.current) return;
    const d = snap.data;
    const tracks = d.tracks || [];
    if (!tracks.length) return;
    const now = performance.now();
    const pos = positionOf(snap, now);
    const rate = Number(d.rate) || 1;
    const atEnd = d.duration > 0 && pos >= d.duration - 0.05;
    const idx = findTrackIndex(tracks, pos);
    const track = tracks[idx];
    const local = clamp(pos - track.start, 0, track.duration || Infinity);

    // Track transition (or first load)
    if (loadedIdxRef.current !== idx) {
      if (now < audioRetryAtRef.current) return;
      loadedIdxRef.current = idx;
      a.src = `${roomPath}/audio/${idx}`;
      a.playbackRate = rate;
      if (d.playing && !atEnd) tryPlay();
      return; // loadedmetadata aligns the position
    }
    if (a.readyState < 1 || a.seeking) return;

    if (!d.playing || atEnd) {
      if (!a.paused) a.pause();
      a.playbackRate = rate;
      if (Math.abs(a.currentTime - local) > 0.25) a.currentTime = local;
      return;
    }

    // Track finished slightly ahead of the shared clock: wait for the boundary.
    if (a.ended && local >= (track.duration || 0) - 1.5) return;

    const drift = a.currentTime - local;
    const abs = Math.abs(drift);
    if (abs > HARD_SEEK_DRIFT && (now - lastSeekRef.current > 1500 || abs > 8)) {
      lastSeekRef.current = now;
      a.currentTime = local;
      a.playbackRate = rate;
    } else if (abs > NUDGE_DRIFT && abs <= HARD_SEEK_DRIFT && !a.paused) {
      a.playbackRate = rate * (drift > 0 ? 1 - NUDGE : 1 + NUDGE);
    } else if (abs <= NUDGE_DRIFT) {
      a.playbackRate = rate;
    }
    if (a.paused) tryPlay();
  }, [roomPath, tryPlay]);

  const alignToClock = useCallback(() => {
    const a = audioRef.current;
    const snap = snapRef.current;
    if (!a || !snap) return;
    const tracks = snap.data.tracks || [];
    const pos = positionOf(snap);
    const idx = findTrackIndex(tracks, pos);
    if (idx === loadedIdxRef.current && tracks[idx]) {
      lastSeekRef.current = performance.now();
      a.currentTime = clamp(pos - tracks[idx].start, 0, tracks[idx].duration || Infinity);
    }
    sync();
  }, [sync]);

  const hasRoom = !!room;
  useEffect(() => {
    if (!hasRoom || fatal) return undefined;
    const t = setInterval(sync, 250);
    return () => clearInterval(t);
  }, [hasRoom, fatal, sync]);

  useEffect(() => {
    sync();
  }, [room, sync]);

  // UI clock while playing
  useEffect(() => {
    if (!room?.playing) return undefined;
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [room?.playing]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = muted;
  }, [muted]);

  useEffect(() => () => stopAudio(), [stopAudio]);

  useEffect(() => {
    document.title = room?.title ? `${room.title} · Listening room` : 'Listening room · Listening For Group';
  }, [room?.title]);

  const enableSound = () => {
    blockedRef.current = false;
    playPendingRef.current = false;
    setBlocked(false);
    tryPlay(); // runs inside the click gesture
  };

  /* ---------- controls ---------- */
  const send = useCallback(
    async (patch) => {
      const snap = snapRef.current;
      if (!snap) return;
      const seq = ++seqRef.current;
      apply({ ...snap.data, position: positionOf(snap), ...patch }, seq); // optimistic
      try {
        const data = await api(roomPath, { method: 'POST', body: patch });
        apply(data, seq);
      } catch (err) {
        if (FATAL.has(err.status) && err.status !== 403 && err.status !== 400) {
          handleFatal(err);
          return;
        }
        showToast(err.message, 'error');
        // force the next poll to win so we snap back to the true room state
        appliedRef.current = Math.min(appliedRef.current, seq - 1);
      }
    },
    [apply, roomPath, handleFatal, showToast],
  );

  const position = drag ?? positionOf(snapRef.current);
  const duration = room?.duration || 0;
  const chapters = room?.chapters || [];
  const chapterIdx = findChapterIndex(chapters, position);
  const chapter = chapterIdx >= 0 ? chapters[chapterIdx] : null;
  const canControl = !!room?.canControl;
  const listeners = room?.listeners || [];

  const seekTo = (p) => send({ position: clamp(p, 0, duration || p) });
  const skip = (delta) => seekTo(positionOf(snapRef.current) + delta);
  const togglePlay = () => {
    if (!room) return;
    const next = !room.playing;
    send({ playing: next });
    if (next) {
      blockedRef.current = false;
      tryPlay(); // unlock audio within the user gesture
    }
  };
  const prevChapter = () => {
    if (!chapters.length) return;
    const p = positionOf(snapRef.current);
    const i = findChapterIndex(chapters, p);
    if (p - chapters[i].start > 3 || i === 0) seekTo(chapters[i].start);
    else seekTo(chapters[i - 1].start);
  };
  const nextChapter = () => {
    const i = findChapterIndex(chapters, positionOf(snapRef.current));
    if (i >= 0 && i < chapters.length - 1) seekTo(chapters[i + 1].start);
  };

  const commitDrag = () => {
    if (drag == null) return;
    const v = drag;
    setDrag(null);
    seekTo(v);
  };

  const copyLink = async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(shareUrl);
      ok = true;
    } catch {
      const input = shareInputRef.current;
      if (input) {
        input.focus();
        input.select();
        try {
          ok = document.execCommand('copy');
        } catch {
          ok = false;
        }
      }
    }
    if (ok) {
      setCopied(true);
      showToast('Invite link copied');
      setTimeout(() => setCopied(false), 2000);
    } else {
      showToast('Couldn’t copy automatically - select the link and copy it.', 'error');
    }
  };

  const nativeShare = async () => {
    try {
      await navigator.share({ title: room?.title || 'Listening room', text: 'Listen along with me', url: shareUrl });
    } catch {
      /* user cancelled */
    }
  };

  const endRoom = async () => {
    setEnding(true);
    try {
      await api(`${roomPath}/end`, { method: 'POST', body: {} });
      setEndOpen(false);
      stopAudio();
      setFatal({ status: 'ended-by-me' });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setEnding(false);
    }
  };

  // Media Session (lock screen / hardware keys)
  const actionsRef = useRef({});
  actionsRef.current = { togglePlay, skip, canControl, playing: !!room?.playing };
  useEffect(() => {
    if (!('mediaSession' in navigator) || !room) return;
    try {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: room.title,
        artist: room.author,
        album: 'Listening For Group',
        artwork: [{ src: `${roomPath}/cover`, sizes: '512x512' }],
      });
    } catch {
      /* unsupported */
    }
  }, [room?.title, room?.author, roomPath]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!('mediaSession' in navigator)) return undefined;
    const ms = navigator.mediaSession;
    const set = (action, fn) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* unsupported action */
      }
    };
    const guard = (fn) => () => actionsRef.current.canControl && fn();
    set('play', guard(() => !actionsRef.current.playing && actionsRef.current.togglePlay()));
    set('pause', guard(() => actionsRef.current.playing && actionsRef.current.togglePlay()));
    set('seekbackward', guard(() => actionsRef.current.skip(-15)));
    set('seekforward', guard(() => actionsRef.current.skip(30)));
    return () => ['play', 'pause', 'seekbackward', 'seekforward'].forEach((a) => set(a, null));
  }, []);

  const signedIn = !!me.user;
  const header = (
    <Header
      user={me.user}
      loading={!me.loaded}
      onSignIn={() => setSignInOpen(true)}
      onSignOut={onSignOut}
    >
      {room && !fatal && (
        <span className={`live-pill ${netError ? 'is-offline' : ''}`}>
          {netError ? <WifiOff size={14} aria-hidden="true" /> : <span className="live-dot" aria-hidden="true" />}
          {netError ? 'Reconnecting' : 'Live'}
        </span>
      )}
    </Header>
  );

  const signInDialog = (
    <Dialog
      open={signInOpen}
      onClose={() => setSignInOpen(false)}
      title="Sign in"
      description="You'll stay right here in the room - the music won't stop."
      size="sm"
    >
      <SignInForm
        autoFocus
        oidc={!!me.oidc}
        onSuccess={async () => {
          setSignInOpen(false);
          await onAuthChange();
          showToast('Signed in. Welcome back!');
        }}
      />
    </Dialog>
  );

  // Rendered at the same tree position in every state so the element survives state changes.
  const audioEl = (
    <audio
      ref={audioRef}
      preload="auto"
      onLoadedMetadata={alignToClock}
      onEnded={sync}
      onWaiting={() => setBuffering(true)}
      onStalled={() => setBuffering(true)}
      onPlaying={() => {
        setBuffering(false);
        setAudioIssue(false);
      }}
      onCanPlay={() => {
        setBuffering(false);
        setAudioIssue(false);
      }}
      onError={() => {
        const a = audioRef.current;
        if (!a || !a.getAttribute('src') || stoppedRef.current) return;
        setAudioIssue(true);
        loadedIdxRef.current = -1;
        audioRetryAtRef.current = performance.now() + 3000;
      }}
    />
  );

  /* ---------- fatal / unavailable states ---------- */
  if (fatal) {
    const endedByMe = fatal.status === 'ended-by-me';
    const needsAuth = fatal.status === 401;
    let title = 'This room is no longer available';
    let text = 'The host may have ended the session, or this invite link has expired. Ask them for a fresh link.';
    if (endedByMe) {
      title = 'Room ended';
      text = 'Everyone has been disconnected. Your place in the book is saved, so you can resume any time.';
    } else if (needsAuth) {
      title = 'Sign in to join this room';
      text = fatal.message;
    } else if (fatal.status === 403) {
      title = 'You can’t join this room';
      text = fatal.message;
    } else if (fatal.status === 400) {
      title = 'This link doesn’t look right';
      text = 'Check that you copied the whole invite link and try again.';
    }
    return (
      <div className="app-shell">
        {header}
        {audioEl}
        <main className="center-screen">
          <div className="state-card">
            <span className="state-icon" aria-hidden="true">
              {endedByMe ? <Square size={22} /> : needsAuth ? <LogIn size={22} /> : <Unplug size={24} />}
            </span>
            <h1 className="state-title">{title}</h1>
            <p className="state-text">{text}</p>
            {needsAuth ? (
              <div className="state-form">
                <SignInForm
                  oidc={!!me.oidc}
                  onSuccess={async () => {
                    await onAuthChange();
                    setFatal(null);
                    setRetryKey((k) => k + 1);
                  }}
                />
              </div>
            ) : (
              <div className="state-actions">
                <Link to="/" className="btn btn-primary btn-md">
                  {signedIn ? 'Back to library' : 'Go to sign in'}
                </Link>
                {!endedByMe && (
                  <Button
                    variant="outline"
                    icon={RotateCw}
                    onClick={() => {
                      setFatal(null);
                      setRetryKey((k) => k + 1);
                    }}
                  >
                    Try again
                  </Button>
                )}
              </div>
            )}
          </div>
        </main>
        {signInDialog}
        <Toast toast={toast} />
      </div>
    );
  }

  /* ---------- loading ---------- */
  if (!room) {
    return (
      <div className="app-shell">
        {header}
        {audioEl}
        <main className="center-screen">
          <div className="state-card state-card-quiet">
            <Spinner size={28} />
            <h1 className="state-title">Joining the room&hellip;</h1>
            <p className="state-text">
              {netError ? `Having trouble reaching the room (${netError}). Retrying…` : 'Syncing up with everyone listening.'}
            </p>
          </div>
        </main>
        {signInDialog}
        <Toast toast={toast} />
      </div>
    );
  }

  const pct = duration > 0 ? (position / duration) * 100 : 0;
  const rateOptions = RATES.includes(room.rate) ? RATES : [...RATES, room.rate].sort((a, b) => a - b);
  const ticks = chapters.length > 1 && chapters.length <= 80 && duration > 0 ? chapters.slice(1) : [];
  const disabledHint = canControl ? undefined : 'Only the host can control playback';

  return (
    <div className="app-shell room-shell">
      {header}
      {audioEl}

      <main className="room-layout">
        <section className="player-card" aria-labelledby="room-title">
          <div className="player-top">
            <div className="room-cover-wrap">
              <Cover src={`${roomPath}/cover`} title={room.title} alt={`Cover of ${room.title}`} className="room-cover" />
              {room.playing && buffering && !blocked && (
                <span className="cover-badge">
                  <Spinner size={14} /> Buffering
                </span>
              )}
            </div>
            <div className="room-meta">
              <p className="eyebrow">
                <Radio size={15} aria-hidden="true" /> Listening room
                <span aria-hidden="true">&middot;</span>
                {listeners.length} {listeners.length === 1 ? 'listener' : 'listeners'}
              </p>
              <h1 id="room-title" className="room-title">{room.title}</h1>
              <p className="room-author">{room.author}</p>
              {chapter && (
                <p className="room-chapter">
                  <ListMusic size={15} aria-hidden="true" />
                  <span>{chapter.title}</span>
                </p>
              )}
              <p className={`room-status ${room.playing ? 'is-playing' : ''}`} aria-live="polite">
                {room.playing ? (
                  <>
                    <span className="eq" aria-hidden="true"><i /><i /><i /></span> Playing together at {formatRate(room.rate)}
                  </>
                ) : (
                  <>Paused{canControl ? '' : ' by the host'}</>
                )}
              </p>
            </div>
          </div>

          {audioIssue && (
            <Alert tone="warning">Having trouble loading this part of the audio. Retrying automatically&hellip;</Alert>
          )}
          {netError && <Alert tone="warning">Connection hiccup &mdash; reconnecting. Playback keeps going locally.</Alert>}

          <div className="scrubber">
            <div className="scrubber-track" style={{ '--pct': `${pct}%` }}>
              {ticks.map((c) => (
                <span key={c.start} className="scrubber-tick" style={{ left: `${(c.start / duration) * 100}%` }} aria-hidden="true" />
              ))}
              <input
                type="range"
                className="range"
                min={0}
                max={Math.max(duration, 1)}
                step={1}
                value={Math.min(position, Math.max(duration, 1))}
                disabled={!canControl}
                title={disabledHint}
                aria-label="Seek"
                aria-valuetext={`${formatTime(position)} of ${formatTime(duration)}`}
                onChange={(e) => setDrag(Number(e.target.value))}
                onPointerUp={commitDrag}
                onKeyUp={commitDrag}
                onTouchEnd={commitDrag}
                onBlur={commitDrag}
              />
            </div>
            <div className="scrubber-times">
              <span>{formatTime(position)}</span>
              <span>-{formatTime(Math.max(0, duration - position))}</span>
            </div>
          </div>

          <div className="transport" role="group" aria-label="Playback controls">
            <button type="button" className="tbtn" onClick={prevChapter} disabled={!canControl || !chapters.length} aria-label="Previous chapter" title={disabledHint || 'Previous chapter'}>
              <SkipBack size={20} />
            </button>
            <button type="button" className="tbtn tbtn-skip" onClick={() => skip(-15)} disabled={!canControl} aria-label="Back 15 seconds" title={disabledHint || 'Back 15 seconds'}>
              <RotateCcw size={22} />
              <span>15</span>
            </button>
            <button
              type="button"
              className="tbtn-play"
              onClick={togglePlay}
              disabled={!canControl}
              aria-label={room.playing ? 'Pause for everyone' : 'Play for everyone'}
              title={disabledHint}
            >
              {room.playing ? <Pause size={30} fill="currentColor" /> : <Play size={30} fill="currentColor" className="play-icon" />}
            </button>
            <button type="button" className="tbtn tbtn-skip" onClick={() => skip(30)} disabled={!canControl} aria-label="Forward 30 seconds" title={disabledHint || 'Forward 30 seconds'}>
              <RotateCw size={22} />
              <span>30</span>
            </button>
            <button
              type="button"
              className="tbtn"
              onClick={nextChapter}
              disabled={!canControl || chapterIdx < 0 || chapterIdx >= chapters.length - 1}
              aria-label="Next chapter"
              title={disabledHint || 'Next chapter'}
            >
              <SkipForward size={20} />
            </button>
          </div>

          <div className="player-secondary">
            <label className="select-wrap" title={disabledHint}>
              <Gauge size={16} aria-hidden="true" />
              <span className="sr-only">Playback speed</span>
              <select className="select" value={room.rate} disabled={!canControl} onChange={(e) => send({ rate: Number(e.target.value) })}>
                {rateOptions.map((r) => (
                  <option key={r} value={r}>{formatRate(r)}</option>
                ))}
              </select>
            </label>
            <button type="button" className={`chip-btn ${muted ? 'is-on' : ''}`} onClick={() => setMuted((m) => !m)} aria-pressed={muted}>
              {muted ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}
              {muted ? 'Muted on this device' : 'Mute for me'}
            </button>
          </div>

          {!canControl && (
            <p className="control-note">
              <Hand size={15} aria-hidden="true" />
              The host is steering playback. You&rsquo;ll stay in sync automatically.
            </p>
          )}
        </section>

        <aside className="room-side">
          <section className="panel" aria-labelledby="share-h">
            <h2 id="share-h" className="panel-title">
              <Share2 size={16} aria-hidden="true" /> Invite listeners
            </h2>
            <p className="panel-text">Anyone with this link can join and listen &mdash; no account needed.</p>
            <div className="share-row">
              <input ref={shareInputRef} className="input share-input" readOnly value={shareUrl} aria-label="Invite link" onFocus={(e) => e.target.select()} />
              <Button size="md" icon={copied ? Check : Copy} onClick={copyLink}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            {typeof navigator.share === 'function' && (
              <Button variant="ghost" size="sm" icon={Share2} onClick={nativeShare} className="share-native">
                Share via&hellip;
              </Button>
            )}
          </section>

          {!signedIn && me.loaded && (
            <section className="panel panel-soft">
              <p className="panel-text">
                You&rsquo;re listening as <strong>{room.name || 'a guest'}</strong>. Sign in to use your account &mdash; you&rsquo;ll stay right here.
              </p>
              <Button variant="outline" size="sm" icon={LogIn} onClick={() => setSignInOpen(true)}>
                Sign in
              </Button>
            </section>
          )}

          <section className="panel" aria-labelledby="listeners-h">
            <h2 id="listeners-h" className="panel-title">
              <Users size={16} aria-hidden="true" /> Listening now
              <span className="section-count">{listeners.length}</span>
            </h2>
            {signedIn && room.name && <p className="panel-text">You&rsquo;re here as <strong>{room.name}</strong>.</p>}
            <ul className="listener-list">
              {listeners.map((l, i) => (
                <li key={`${l.name}-${i}`} className="listener">
                  <Avatar name={l.name} size={32} tone={l.owner ? 'host' : undefined} />
                  <span className="listener-name">
                    {l.name}
                    {l.name === room.name && <span className="muted"> (you)</span>}
                  </span>
                  {l.owner && (
                    <span className="badge">
                      <Crown size={12} aria-hidden="true" /> Host
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>

          {room.isOwner && (
            <section className="panel" aria-labelledby="host-h">
              <h2 id="host-h" className="panel-title">
                <Crown size={16} aria-hidden="true" /> Host controls
              </h2>
              <Switch
                checked={!!room.guestControl}
                onChange={(v) => send({ guestControl: v })}
                label="Let guests control playback"
                description="Anyone in the room can play, pause, seek and change speed."
              />
              <div className="divider" />
              <Button variant="danger-outline" size="sm" icon={Square} onClick={() => setEndOpen(true)}>
                End room for everyone
              </Button>
            </section>
          )}

          {chapters.length > 0 && (
            <section className="panel" aria-labelledby="chapters-h">
              <h2 id="chapters-h" className="panel-title">
                <ListMusic size={16} aria-hidden="true" /> Chapters
                <span className="section-count">{chapters.length}</span>
              </h2>
              <ol className="chapter-list">
                {chapters.map((c, i) => (
                  <li key={`${c.start}-${i}`}>
                    <button
                      type="button"
                      className={`chapter ${i === chapterIdx ? 'is-current' : ''}`}
                      disabled={!canControl}
                      aria-current={i === chapterIdx ? 'true' : undefined}
                      onClick={() => seekTo(c.start)}
                    >
                      <span className="chapter-num">{i + 1}</span>
                      <span className="chapter-title">{c.title}</span>
                      <span className="chapter-time">{formatTime(c.start)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </aside>
      </main>

      {blocked && room.playing && (
        <div className="sound-gate" role="dialog" aria-modal="true" aria-labelledby="gate-h">
          <button type="button" className="sound-gate-card" onClick={enableSound} autoFocus>
            <span className="sound-gate-icon" aria-hidden="true">
              <Volume2 size={28} />
            </span>
            <span id="gate-h" className="sound-gate-title">Tap to enable sound</span>
            <span className="sound-gate-text">The group is already listening. Your browser needs one tap before it can play audio.</span>
          </button>
        </div>
      )}

      <Dialog
        open={endOpen}
        onClose={() => !ending && setEndOpen(false)}
        title="End this room?"
        description="Playback stops for everyone and the invite link stops working. Your progress is kept."
        size="sm"
      >
        <div className="dialog-actions">
          <Button variant="outline" onClick={() => setEndOpen(false)} disabled={ending}>
            Keep listening
          </Button>
          <Button variant="danger" loading={ending} onClick={endRoom}>
            End room
          </Button>
        </div>
      </Dialog>

      {signInDialog}
      <Toast toast={toast} />
    </div>
  );
}
