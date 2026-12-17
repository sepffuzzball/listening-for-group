import { useCallback, useEffect, useState } from 'react';
import { Compass, RotateCw, X } from 'lucide-react';
import { api } from './api.js';
import { usePath, Link } from './router.jsx';
import SignInPage from './SignIn.jsx';
import Library from './Library.jsx';
import Room from './Room.jsx';
import { Brand, Button, Spinner } from './ui.jsx';

export default function App() {
  const path = usePath();
  const [me, setMe] = useState({ status: 'loading', loaded: false, user: null, history: [], oidc: false, error: null });
  const [signinFailed, setSigninFailed] = useState(false);

  const loadMe = useCallback(async () => {
    setMe((m) => ({ ...m, status: 'loading' }));
    try {
      const data = await api('/api/me');
      setMe({ status: 'ready', loaded: true, user: data?.user ?? null, history: data?.history ?? [], oidc: data?.oidc === true, error: null });
    } catch (err) {
      setMe((m) => ({ ...m, status: 'error', error: err.message }));
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api('/api/logout', { method: 'POST', body: {} });
    } finally {
      await loadMe();
    }
  }, [loadMe]);

  useEffect(() => {
    loadMe();
  }, [loadMe]);

  // The OIDC callback redirects back with ?signin=failed on error: surface it
  // once, then strip the flag so a reload or shared link doesn't repeat it.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('signin') !== 'failed') return;
    setSigninFailed(true);
    url.searchParams.delete('signin');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const notice = signinFailed ? <SigninFailedNotice onDismiss={() => setSigninFailed(false)} /> : null;
  return (
    <>
      <Screen path={path} me={me} loadMe={loadMe} signOut={signOut} />
      {notice}
    </>
  );
}

function Screen({ path, me, loadMe, signOut }) {
  const roomMatch = path.match(/^\/room\/([A-Za-z0-9_-]+)\/?$/);
  if (!roomMatch && path !== '/' && path !== '') return <NotFound />;

  if (!me.loaded && me.status !== 'error') {
    return (
      <div className="center-screen">
        <Spinner size={28} label="Loading" />
      </div>
    );
  }
  if (!me.loaded && me.status === 'error') {
    return (
      <div className="center-screen">
        <div className="state-card">
          <Brand size={40} />
          <h1 className="state-title">We couldn&rsquo;t connect</h1>
          <p className="state-text">{me.error}</p>
          <Button icon={RotateCw} onClick={loadMe}>Try again</Button>
        </div>
      </div>
    );
  }
  if (roomMatch) {
    const roomId = roomMatch[1];
    return <Room key={roomId} roomId={roomId} me={me} onAuthChange={loadMe} onSignOut={signOut} />;
  }
  if (!me.user) return <SignInPage onSignedIn={loadMe} oidc={me.oidc} />;
  return <Library me={me} onRefresh={loadMe} onSignOut={signOut} />;
}

function SigninFailedNotice({ onDismiss }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDismiss]);
  return (
    <div className="notice-region">
      <div className="notice notice-error" role="alert">
        <p>
          <strong>Single sign-on didn&rsquo;t complete.</strong> Try again, or sign in with your username and password.
        </p>
        <button type="button" className="notice-close" onClick={onDismiss} aria-label="Dismiss sign-in error">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function NotFound() {
  useEffect(() => {
    document.title = 'Not found · Listening For Group';
  }, []);
  return (
    <div className="center-screen">
      <div className="state-card">
        <span className="state-icon" aria-hidden="true">
          <Compass size={26} />
        </span>
        <h1 className="state-title">This page wandered off</h1>
        <p className="state-text">The address doesn&rsquo;t match anything here. Head back to your library to start or join a room.</p>
        <Link to="/" className="btn btn-primary btn-md">Go to library</Link>
      </div>
    </div>
  );
}
