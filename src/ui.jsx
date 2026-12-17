import { useEffect, useId, useRef, useState } from 'react';
import { BookOpen, LoaderCircle, X } from 'lucide-react';
import { Link } from './router.jsx';
import { initials } from './format.js';

export function Logo({ size = 36, className = '' }) {
  return (
    <svg className={`logo-mark ${className}`} width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="11" fill="var(--logo-bg)" />
      <path d="M11.5 19.5v-2.2C11.5 11 15.3 8 20 8s8.5 3 8.5 9.3v2.2" fill="none" stroke="#fffbf3" strokeWidth="2.2" strokeLinecap="round" />
      <rect x="9" y="16.8" width="4.6" height="7.2" rx="2" fill="var(--gold)" />
      <rect x="26.4" y="16.8" width="4.6" height="7.2" rx="2" fill="var(--gold)" />
      <path d="M20 31c-2.4-1.7-5.2-2.3-8.2-1.9v-3.6c3-.4 5.8.3 8.2 2 2.4-1.7 5.2-2.4 8.2-2v3.6c-3-.4-5.8.2-8.2 1.9z" fill="#fffbf3" />
    </svg>
  );
}

export function Brand({ to, size = 36, tagline }) {
  const content = (
    <>
      <Logo size={size} />
      <span className="brand-text">
        <span className="brand-word">LFG</span>
        {tagline && <span className="brand-tagline">{tagline}</span>}
      </span>
    </>
  );
  if (to) {
    return (
      <Link to={to} className="brand" aria-label="Listening For Group home">
        {content}
      </Link>
    );
  }
  return <div className="brand">{content}</div>;
}

export function Spinner({ size = 18, label }) {
  return (
    <span className="spinner" role={label ? 'status' : undefined}>
      <LoaderCircle size={size} aria-hidden="true" />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}

export function Button({ variant = 'primary', size = 'md', loading = false, icon: Icon, children, className = '', disabled, ...props }) {
  return (
    <button
      type="button"
      className={`btn btn-${variant} btn-${size} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Spinner size={size === 'lg' ? 18 : 16} /> : Icon ? <Icon size={size === 'sm' ? 15 : 17} aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Cover({ src, title, alt = '', className = '' }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (failed || !src) {
    return (
      <div className={`cover cover-fallback ${className}`} role={alt ? 'img' : undefined} aria-label={alt || undefined}>
        <BookOpen size={22} aria-hidden="true" />
        <span aria-hidden="true">{title}</span>
      </div>
    );
  }
  return <img className={`cover ${className}`} src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}

export function Avatar({ name, size = 32, tone }) {
  return (
    <span className={`avatar ${tone ? `avatar-${tone}` : ''}`} style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function Switch({ checked, onChange, disabled, label, description }) {
  const id = useId();
  return (
    <div className="switch-row">
      <div className="switch-text">
        <label htmlFor={id} className="switch-label">{label}</label>
        {description && <p className="switch-desc" id={`${id}-d`}>{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description ? `${id}-d` : undefined}
        disabled={disabled}
        className="switch"
        onClick={() => onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

export function Dialog({ open, onClose, title, description, children, size = 'md' }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`dialog dialog-${size}`}
      aria-labelledby={titleId}
      onClose={() => open && onClose()}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && (
        <div className="dialog-inner">
          <div className="dialog-head">
            <h2 id={titleId} className="dialog-title">{title}</h2>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {description && <p className="dialog-desc">{description}</p>}
          {children}
        </div>
      )}
    </dialog>
  );
}

export function Toast({ toast }) {
  return (
    <div className="toast-region" aria-live="polite" aria-atomic="true">
      {toast && (
        <div key={toast.id} className={`toast toast-${toast.tone || 'default'}`} role={toast.tone === 'error' ? 'alert' : 'status'}>
          {toast.message}
        </div>
      )}
    </div>
  );
}

export function useToast() {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = (message, tone = 'default') => {
    clearTimeout(timer.current);
    setToast({ id: Date.now(), message, tone });
    timer.current = setTimeout(() => setToast(null), tone === 'error' ? 4800 : 2600);
  };
  return [toast, show];
}

export function Alert({ children, tone = 'error', action }) {
  return (
    <div className={`alert alert-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <div className="alert-body">{children}</div>
      {action}
    </div>
  );
}
