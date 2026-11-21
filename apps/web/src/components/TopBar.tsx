import React from 'react';
import type { User } from '../api/client';

interface TopBarProps {
  currentRoute: string;
  onNavigate: (route: string) => void;
  user: User | null;
  onSignOut: () => void;
  onOpenSettings: () => void;
  density: 'compact' | 'comfortable';
  onToggleDensity: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  currentRoute,
  onNavigate,
  user,
  onSignOut,
  onOpenSettings,
  density,
  onToggleDensity,
}) => {
  const isComfortable = density === 'comfortable';

  return (
    <header className="top">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="topr">
        <a
          className="brand"
          href={user?.role === 'admin' ? '#/admin' : user ? '#/collection' : '#/cards'}
          onClick={(e) => {
            e.preventDefault();
            onNavigate(user?.role === 'admin' ? 'admin' : user ? 'collection' : 'cards');
          }}
          aria-label="Arcana home"
        >
          ARC<em>ANA</em>
        </a>

        {user?.role !== 'admin' && (
          <nav aria-label="Primary">
            <a
              href="#/cards"
              aria-current={currentRoute === 'cards' ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                onNavigate('cards');
              }}
            >
              Cards
            </a>
            <a
              href="#/collection"
              aria-current={currentRoute === 'collection' ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                onNavigate('collection');
              }}
            >
              Collection
            </a>
            <span className="top-nav-disabled" title="Decks will be available in later milestone">
              <a
                href="#/decks"
                aria-disabled="true"
                tabIndex={-1}
                onClick={(e) => {
                  e.preventDefault();
                }}
              >
                Decks
              </a>
            </span>
            <a
              href="#/import"
              aria-current={currentRoute === 'import' ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                onNavigate('import');
              }}
            >
              Import
            </a>
          </nav>
        )}

        <span className="sp" />

        <button
          className="lnk hm"
          id="dens"
          onClick={onToggleDensity}
          aria-pressed={isComfortable}
          title="Switch row density"
        >
          {isComfortable ? 'Comfortable rows' : 'Compact rows'}
        </button>

        {user ? (
          <>
            <span className="user" title={`Signed in as ${user.username}`}>
              {user.username}
            </span>
            <button
              className="lnk"
              onClick={onOpenSettings}
              title="Account settings"
              style={{ marginLeft: 8 }}
            >
              Settings
            </button>
            <button
              className="lnk"
              onClick={onSignOut}
              title="Sign out of your account"
              style={{ marginLeft: 8 }}
            >
              Sign out
            </button>
          </>
        ) : (
          <a
            className="lnk"
            href="#/login"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('login');
            }}
            style={{ marginLeft: 8 }}
          >
            Sign in
          </a>
        )}
      </div>
    </header>
  );
};
