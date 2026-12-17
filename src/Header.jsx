import { useState } from 'react';
import { LogIn, LogOut } from 'lucide-react';
import ThemeToggle from './ThemeToggle.jsx';
import { Avatar, Brand, Button } from './ui.jsx';

export default function Header({ user, loading, onSignIn, onSignOut, children }) {
  const [signingOut, setSigningOut] = useState(false);
  return (
    <header className="app-header">
      <div className="app-header-inner">
        <Brand to="/" size={34} />
        <div className="header-right">
          {children}
          <ThemeToggle />
          {user ? (
            <div className="user-chip">
              <Avatar name={user.name} size={30} />
              <span className="user-name">{user.name}</span>
              <Button
                variant="ghost"
                size="sm"
                icon={LogOut}
                loading={signingOut}
                aria-label="Sign out"
                onClick={async () => {
                  setSigningOut(true);
                  try {
                    await onSignOut();
                  } finally {
                    setSigningOut(false);
                  }
                }}
              >
                <span className="hide-sm">Sign out</span>
              </Button>
            </div>
          ) : !loading && onSignIn ? (
            <Button variant="outline" size="sm" icon={LogIn} onClick={onSignIn}>
              Sign in
            </Button>
          ) : null}
        </div>
      </div>
    </header>
  );
}
