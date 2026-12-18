import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Hand, ListMusic, LogIn, Radio, RotateCw, Share2, Square, Unplug, Volume2, WifiOff } from 'lucide-react';
import { api } from './api.js';
import { Link } from './router.jsx';
import { clamp, findChapterIndex, findTrackIndex, formatTime } from './format.js';
import { createRoomClock, playbackCorrection } from './playbackSync.js';
import Header from './Header.jsx';
import { SignInForm } from './SignIn.jsx';
import { Alert, Button, Cover, Dialog, Spinner, Toast, useToast } from './ui.jsx';
import ListenerPanel from './ListenerPanel.jsx';
import PlaybackDock from './PlaybackDock.jsx';
const FATAL = new Set([400, 401, 403, 404, 410]);
const ROOM_TIMEOUT_MS = 5000;
const NETWORK_ERROR = 'Can’t reach the server. Check your connection and try again.';

function createRequestSignal(external) {
  let timedOut = false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, ROOM_TIMEOUT_MS);
  const onExternal = () => ctrl.abort();
  if (external) {
    if (external.aborted) ctrl.abort();
    else external.addEventListener('abort', onExternal, { once: true });
  }
  return {
    signal: ctrl.signal,
    isTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (external) external.removeEventListener('abort', onExternal);
    },
  };
}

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

function setAudioRate(audio, target, nominal) {
  const diff = Math.abs(audio.playbackRate - target);
  if (diff >= 0.003 || (Math.abs(target - nominal) < 1e-9 && diff > 0)) {
    audio.playbackRate = target;
  }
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
  const [signInOpen, setSignInOpen] = useState(false);
  const [endOpen, setEndOpen] = useState(false);
  const [ending, setEnding] = useState(false);
  const [copied, setCopied] = useState(false);
  // Chapter titles can spoil the story, so the list starts collapsed for
  // everyone and resets whenever a different room is opened.
  const [chaptersOpen, setChaptersOpen] = useState(false);
  useEffect(() => {
    setChaptersOpen(false);
  }, [roomId]);
  const [toast, showToast] = useToast();
  const [, tick] = useReducer((x) => x + 1, 0);

  const snapRef = useRef(null);
  const seqRef = useRef(0);
  const appliedRef = useRef(0);
  const latestMutationSeqRef = useRef(0);
  const clockRef = useRef(null);
  if (!clockRef.current) clockRef.current = createRoomClock();
  const pendingMutationsRef = useRef(0);
  const mutationQueueRef = useRef(Promise.resolve());
  const wakePollRef = useRef(() => {});
  const seekPendingRef = useRef(false);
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
  const apply = useCallback((data, seq, at = performance.now()) => {
    if (!data || seq < appliedRef.current) return false;
    appliedRef.current = seq;
    const prev = snapRef.current;
    if (prev) {
      const now = performance.now();
      const previousPos = positionOf(prev, now);
      const nextPos = positionOf({ data, at }, now);
      if (Math.abs(nextPos - previousPos) > 0.12) seekPendingRef.current = true;
    }
    snapRef.current = { data, at };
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
    if (fatal) return undefined;
    let stopped = false;
    let timer = null;
    let inFlight = false;
    let dirty = false;
    const ctrl = new AbortController();
    stoppedRef.current = false;

    function schedulePoll(delay) {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(runPoll, delay);
    }

    function wake() {
      if (stopped) return;
      dirty = true;
      if (inFlight) return;
      schedulePoll(0);
    }
    wakePollRef.current = wake;

    async function runPoll() {
      timer = null;
      if (stopped) return;
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      dirty = false;
      const seq = ++seqRef.current;
      const sentAt = performance.now();
      const beganDuringWrite = pendingMutationsRef.current > 0;
      const req = createRequestSignal(ctrl.signal);
      try {
        const data = await api(roomPath, { signal: req.signal });
        const receivedAt = performance.now();
        if (stopped) return;
        if (!beganDuringWrite && pendingMutationsRef.current === 0 && seq > latestMutationSeqRef.current) {
          const at = clockRef.current(data && data.serverTime, sentAt, receivedAt);
          apply(data, seq, at);
        }
        setNetError(null);
      } catch (err) {
        if (stopped) return;
        if (err.name === 'AbortError' && !req.isTimeout()) return;
        if (FATAL.has(err.status)) {
          handleFatal(err);
          return;
        }
        setNetError(req.isTimeout() ? NETWORK_ERROR : err.message);
      } finally {
        req.cleanup();
        inFlight = false;
      }
      if (stopped) return;
      const again = dirty;
      dirty = false;
      schedulePoll(again ? 0 : 1000);
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') wake();
    };
    document.addEventListener('visibilitychange', onVisibility);

    let events = null;
    if (typeof EventSource !== 'undefined') {
      try {
        events = new EventSource(`${roomPath}/events`);
        events.onmessage = (event) => {
          if (event && String(event.data).trim() === 'change') wake();
        };
        events.onerror = () => {
          /* SSE failures are not fatal; the browser reconnects and polling continues */
        };
      } catch {
        events = null;
      }
    }

    runPoll();
    return () => {
      stopped = true;
      wakePollRef.current = () => {};
      ctrl.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      if (events) events.close();
    };
  }, [roomPath, retryKey, fatal, apply, handleFatal]);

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
    const shouldPlay = d.playing && !atEnd;
    const idx = findTrackIndex(tracks, pos);
    const track = tracks[idx];
    const local = clamp(pos - track.start, 0, track.duration || Infinity);

    // Track transition (or first load)
    if (loadedIdxRef.current !== idx) {
      if (now < audioRetryAtRef.current) {
        if (!shouldPlay && !a.paused) a.pause();
        return;
      }
      loadedIdxRef.current = idx;
      if (!shouldPlay) a.pause();
      a.src = `${roomPath}/audio/${idx}`;
      setAudioRate(a, rate, rate);
      if (shouldPlay) tryPlay();
      return; // loadedmetadata aligns the position
    }

    // Stop promptly on pause, even while seeking or before metadata is ready.
    if (!shouldPlay) {
      if (!a.paused) a.pause();
      setAudioRate(a, rate, rate);
      if (a.readyState < 1 || a.seeking) return;
      const drift = a.currentTime - local;
      const starting = seekPendingRef.current;
      const canSeek = now - lastSeekRef.current > 1500 || Math.abs(drift) > 8;
      const correction = playbackCorrection({
        drift,
        rate,
        paused: true,
        starting,
        previousRate: a.playbackRate,
        canSeek,
      });
      setAudioRate(a, correction.playbackRate, rate);
      if (correction.seek) {
        lastSeekRef.current = now;
        a.currentTime = local;
      }
      seekPendingRef.current = false;
      return;
    }

    if (a.readyState < 1 || a.seeking) {
      if (a.paused) tryPlay();
      return;
    }

    // Track finished slightly ahead of the shared clock: wait for the boundary.
    if (a.ended && local >= (track.duration || 0) - 1.5) return;

    const drift = a.currentTime - local;
    const starting = a.paused || seekPendingRef.current;
    const canSeek = now - lastSeekRef.current > 1500 || Math.abs(drift) > 8;
    const correction = playbackCorrection({
      drift,
      rate,
      paused: false,
      starting,
      previousRate: a.playbackRate,
      canSeek,
    });
    if (correction.seek) {
      lastSeekRef.current = now;
      a.currentTime = local;
    }
    setAudioRate(a, correction.playbackRate, rate);
    seekPendingRef.current = false;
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
    (patch) => {
      const snap = snapRef.current;
      if (!snap) return Promise.resolve();
      const now = performance.now();
      const identity = (snap.data.listeners || []).find((l) => l.self)?.id;
      const seq = ++seqRef.current;
      latestMutationSeqRef.current = seq;
      const permissionPatch = 'listenerControl' in patch || 'guestControl' in patch;
      if (!permissionPatch) {
        apply({ ...snap.data, position: positionOf(snap, now), ...patch }, seq, now); // optimistic
      }
      pendingMutationsRef.current += 1;
      const run = async () => {
        try {
          if (stoppedRef.current) return;
          const currentIdentity = (snapRef.current?.data?.listeners || []).find((l) => l.self)?.id;
          if (currentIdentity !== identity) return;
          const headers =
            identity !== undefined && identity !== null ? { 'X-LFG-Listener': String(identity) } : undefined;
          const req = createRequestSignal();
          try {
            const sentAt = performance.now();
            const data = await api(roomPath, { method: 'POST', body: patch, headers, signal: req.signal });
            const receivedAt = performance.now();
            if (stoppedRef.current) return;
            if (pendingMutationsRef.current === 1 && latestMutationSeqRef.current === seq) {
              const at = clockRef.current(data && data.serverTime, sentAt, receivedAt);
              apply(data, seq, at);
            }
          } catch (err) {
            if (stoppedRef.current) return;
            if (err.name === 'AbortError' && !req.isTimeout()) return;
            if (FATAL.has(err.status) && err.status !== 403 && err.status !== 400) {
              handleFatal(err);
              return;
            }
            showToast(req.isTimeout() ? NETWORK_ERROR : err.message, 'error');
          } finally {
            req.cleanup();
          }
        } finally {
          pendingMutationsRef.current -= 1;
          if (pendingMutationsRef.current === 0 && !stoppedRef.current) wakePollRef.current();
        }
      };
      const next = mutationQueueRef.current.then(run, run);
      mutationQueueRef.current = next;
      return next;
    },
    [apply, roomPath, handleFatal, showToast],
  );

  const position = positionOf(snapRef.current);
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
      sync(); // align paused media to the resumed clock immediately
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
    const req = createRequestSignal();
    try {
      await api(`${roomPath}/end`, { method: 'POST', body: {}, signal: req.signal });
      setEndOpen(false);
      stopAudio();
      setFatal({ status: 'ended-by-me' });
    } catch (err) {
      if (err.name !== 'AbortError' || req.isTimeout()) {
        showToast(req.isTimeout() ? NETWORK_ERROR : err.message, 'error');
      }
    } finally {
      req.cleanup();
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
                  'Paused'
                )}
              </p>
            </div>
          </div>

          {audioIssue && (
            <Alert tone="warning">Having trouble loading this part of the audio. Retrying automatically&hellip;</Alert>
          )}
          {netError && <Alert tone="warning">Connection hiccup &mdash; reconnecting. Playback keeps going locally.</Alert>}

          {!canControl && (
            <p className="control-note">
              <Hand size={15} aria-hidden="true" />
              You&rsquo;re listening along &mdash; playback controls are off for you right now. You&rsquo;ll stay in sync automatically.
            </p>
          )}
        </section>

        {chapters.length > 0 && (
          <section className="panel room-chapters" aria-labelledby="chapters-h">
            <h2 id="chapters-h" className="panel-title chapters-heading">
              <button
                type="button"
                className="chapters-toggle"
                aria-expanded={chaptersOpen}
                aria-controls="chapters-region"
                onClick={() => setChaptersOpen((open) => !open)}
              >
                <ListMusic size={16} aria-hidden="true" />
                <span>Chapters</span>
                <span className="section-count">{chapters.length}</span>
                <span className="chapters-toggle-hint">{chaptersOpen ? 'Hide' : 'Show'}</span>
                <ChevronDown size={18} aria-hidden="true" className="chapters-chevron" />
              </button>
            </h2>
            <div id="chapters-region" className="chapters-region" hidden={!chaptersOpen}>
              {chaptersOpen && (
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
              )}
            </div>
          </section>
        )}

        <aside className="room-side">
          <ListenerPanel room={room} send={send} />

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

          {room.isOwner && (
            <div className="room-end">
              <span className="room-end-text">Done for now? Ending closes the room for everyone.</span>
              <Button variant="danger-outline" size="sm" icon={Square} onClick={() => setEndOpen(true)}>
                End room for everyone
              </Button>
            </div>
          )}
        </aside>
      </main>

      <PlaybackDock
        room={room}
        roomPath={roomPath}
        position={position}
        send={send}
        seekTo={seekTo}
        togglePlay={togglePlay}
        prevChapter={prevChapter}
        nextChapter={nextChapter}
        skip={skip}
        muted={muted}
        setMuted={setMuted}
      />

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
