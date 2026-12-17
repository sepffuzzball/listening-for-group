import { useEffect, useId, useState } from 'react';
import { ArrowRight, Eye, EyeOff, Link2, LockKeyhole, UserRound } from 'lucide-react';
import { api } from './api.js';
import Illustration from './Illustration.jsx';
import { Brand, Button } from './ui.jsx';

export function SignInForm({ onSuccess, autoFocus = false, submitLabel = 'Sign in' }) {
  const uid = useId();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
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
      <Button type="submit" size="lg" className="btn-block" loading={busy}>
        {busy ? 'Signing in…' : submitLabel}
        {!busy && <ArrowRight size={18} aria-hidden="true" />}
      </Button>
    </form>
  );
}

export default function SignInPage({ onSignedIn }) {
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
          <Brand size={40} tagline="Audiobooks, in sync" />
          <h1 className="signin-title">Listening For Group</h1>
          <p className="signin-lede">
            Sign in to open a listening room and share one link &mdash; everyone hears the same page at the same moment.
          </p>
          <SignInForm onSuccess={onSignedIn} autoFocus />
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
