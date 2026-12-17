import { useEffect, useId, useState } from 'react';
import { ArrowRight, Eye, EyeOff, KeyRound, Link2, LockKeyhole, UserRound } from 'lucide-react';
import { api } from './api.js';
import Illustration from './Illustration.jsx';
import ThemeToggle from './ThemeToggle.jsx';
import { Brand, Button } from './ui.jsx';

export function SignInForm({ onSuccess, autoFocus = false, submitLabel = 'Sign in', oidc = false }) {
  const uid = useId();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [oidcBusy, setOidcBusy] = useState(false);

  // Coming back via the browser's Back button can restore this page from the
  // bfcache mid-redirect; re-enable the button in that case.
  useEffect(() => {
    const onShow = (e) => {
      if (e.persisted) setOidcBusy(false);
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const startOidc = async () => {
    if (busy || oidcBusy) return;
    setOidcBusy(true);
    setError('');
    try {
      const data = await api('/api/oidc/start', { method: 'POST', body: { returnTo: window.location.pathname } });
      const target = typeof data?.url === 'string' ? new URL(data.url, window.location.href) : null;
      if (!target || (target.protocol !== 'https:' && target.protocol !== 'http:')) {
        throw new Error('Single sign-on isn’t available right now. Try again in a moment.');
      }
      window.location.assign(target.href);
    } catch (err) {
      setError(err.message);
      setOidcBusy(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy || oidcBusy) return;
    if (!username.trim() || !password) {
      setError('Enter your username and password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api('/api/login', { method: 'POST', body: { username: username.trim(), password } });
      await onSuccess?.();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <form className="signin-form" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor={`${uid}-u`} className="field-label">Username</label>
        <div className="input-wrap">
          <UserRound className="input-icon" size={18} aria-hidden="true" />
          <input
            id={`${uid}-u`}
            className="input"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus={autoFocus}
            placeholder="your-username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            aria-invalid={!!error && !username.trim()}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${uid}-p`} className="field-label">Password</label>
        <div className="input-wrap">
          <LockKeyhole className="input-icon" size={18} aria-hidden="true" />
          <input
            id={`${uid}-p`}
            className="input input-has-action"
            name="password"
            type={show ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="Your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!error && !password}
          />
          <button
            type="button"
            className="input-action"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? 'Hide password' : 'Show password'}
            aria-pressed={show}
          >
            {show ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
          </button>
        </div>
      </div>
      <div className="form-error" role="alert" aria-live="assertive">
        {error}
      </div>
      <Button type="submit" size="lg" className="btn-block" loading={busy} disabled={oidcBusy}>
        {busy ? 'Signing in…' : submitLabel}
        {!busy && <ArrowRight size={18} aria-hidden="true" />}
      </Button>
      {oidc && (
        <>
          <div className="signin-divider" aria-hidden="true">
            <span>or</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="lg"
            icon={KeyRound}
            className="btn-block btn-oidc"
            loading={oidcBusy}
            disabled={busy}
            onClick={startOidc}
          >
            {oidcBusy ? 'Redirecting…' : 'Sign in with OpenID Connect'}
          </Button>
        </>
      )}
    </form>
  );
}

export default function SignInPage({ onSignedIn, oidc = false }) {
  useEffect(() => {
    document.title = 'Sign in · Listening For Group';
  }, []);

  return (
    <main className="signin-page">
      <div className="signin-card">
        <div className="signin-art">
          <Illustration className="signin-art-svg" preserve="xMidYMax slice" />
          <p className="signin-art-chip">
            <span className="chip-dot" aria-hidden="true" />
            Every chapter, together
          </p>
        </div>
        <div className="signin-panel">
          <div className="signin-brand-row">
            <Brand size={40} tagline="Audiobooks, in sync" />
            <ThemeToggle />
          </div>
          <h1 className="signin-title">Listening For Group</h1>
          <p className="signin-lede">
            Sign in to open a listening room and share one link &mdash; everyone hears the same page at the same moment.
          </p>
          <SignInForm onSuccess={onSignedIn} oidc={oidc} autoFocus />
          <div className="invite-hint">
            <span className="invite-hint-icon" aria-hidden="true">
              <Link2 size={16} />
            </span>
            <p>
              <strong>Got an invite link?</strong> Open it directly to join the room &mdash; no account needed to listen.
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
