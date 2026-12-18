import { Crown, Hand, Headphones, ShieldCheck, ShieldOff, Users } from 'lucide-react';
import { Avatar, Button } from './ui.jsx';
import './dock.css';

export default function ListenerPanel({ room, send }) {
  if (!room) return null;
  const listeners = room.listeners || [];
  const isHost = !!room.isOwner || listeners.some((l) => l.self && l.owner);
  const guests = listeners.filter((l) => !l.owner);
  const allowed = guests.filter((l) => l.canControl).length;
  const defaultAllow = !!room.guestControl;
  const state = !guests.length ? 'empty' : allowed === 0 ? 'none' : allowed === guests.length ? 'all' : 'mixed';

  const summary = {
    empty: 'No guests yet',
    none: 'Only you can control playback',
    all: guests.length === 1 ? 'Your guest can control playback' : `All ${guests.length} guests can control playback`,
    mixed: `${allowed} of ${guests.length} guests can control playback`,
  }[state];

  return (
    <section className="panel listener-panel" aria-labelledby="lp-heading">
      <h2 id="lp-heading" className="panel-title">
        <Users size={16} aria-hidden="true" /> Listening now
        <span className="section-count">{listeners.length}</span>
      </h2>

      {isHost && (
        <div className="lp-control" role="group" aria-labelledby="lp-control-h">
          <div className="lp-control-head">
            <p id="lp-control-h" className="lp-control-title">Guest control</p>
            <span className={`lp-state lp-state-${state}`}>
              {state === 'mixed' ? 'Mixed' : state === 'all' ? 'Everyone' : state === 'none' ? 'Host only' : 'Waiting'}
            </span>
          </div>
          <p className="lp-control-summary" aria-live="polite">
            {summary}. New listeners join{' '}
            <strong>{defaultAllow ? 'with control' : 'listen-only'}</strong>.
          </p>
          <div className="lp-control-actions">
            <Button variant="outline" size="sm" icon={ShieldCheck} onClick={() => send({ guestControl: true })}>
              Allow all
            </Button>
            <Button variant="outline" size="sm" icon={ShieldOff} onClick={() => send({ guestControl: false })}>
              Revoke all
            </Button>
          </div>
          <p className="lp-control-hint">Resets individual permissions.</p>
        </div>
      )}

      <ul className="lp-list">
        {listeners.map((l, i) => {
          const name = l.name || 'Guest';
          return (
            <li key={l.id ?? `${name}-${i}`} className={`lp-item ${l.self ? 'is-self' : ''}`}>
              <Avatar name={name} size={32} tone={l.owner ? 'host' : undefined} />
              <span className="lp-name">
                <span className="lp-name-text">{name}</span>
                {l.self && <span className="lp-you">You</span>}
              </span>
              {l.owner ? (
                <span className="badge lp-host">
                  <Crown size={12} aria-hidden="true" /> Host
                </span>
              ) : isHost ? (
                <ListenerToggle listener={l} name={name} send={send} />
              ) : (
                <span className={`lp-role ${l.canControl ? 'is-control' : ''}`}>
                  {l.canControl ? <Hand size={13} aria-hidden="true" /> : <Headphones size={13} aria-hidden="true" />}
                  {l.canControl ? 'Can control' : 'Listening'}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ListenerToggle({ listener, name, send }) {
  const on = !!listener.canControl;
  const disabled = listener.id == null;
  return (
    <span className="lp-toggle">
      <span className={`lp-toggle-text ${on ? 'is-control' : ''}`} aria-hidden="true">
        {on ? 'Can control' : 'Listening'}
      </span>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={on}
        aria-label={`Let ${name} control playback`}
        disabled={disabled}
        title={on ? `Revoke ${name}'s control` : `Let ${name} control playback`}
        onClick={() => send({ listenerControl: { id: listener.id, allowed: !on } })}
      >
        <span className="switch-thumb" />
      </button>
    </span>
  );
}
