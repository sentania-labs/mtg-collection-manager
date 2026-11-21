import React, { useEffect, useState } from 'react';
import { api, type CatalogStatus, type User } from './api/client';
import { AccountSettingsModal } from './components/AccountSettingsModal';
import { Footer } from './components/Footer';
import { TopBar } from './components/TopBar';
import { CardSearchView } from './views/CardSearchView';
import { CollectionView } from './views/CollectionView';
import { ImportView } from './views/ImportView';
import { AdminView } from './views/AdminView';
import { SignInView } from './views/SignInView';

export const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [route, setRoute] = useState<string>('collection');
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Density setting: compact by default, persisted in localStorage
  const [density, setDensity] = useState<'compact' | 'comfortable'>(() => {
    return (
      (localStorage.getItem('arcana_density') as 'compact' | 'comfortable' | null) ?? 'compact'
    );
  });

  // Apply density class to body
  useEffect(() => {
    document.body.classList.toggle('comfy', density === 'comfortable');
    localStorage.setItem('arcana_density', density);
  }, [density]);

  const toggleDensity = () => {
    setDensity((prev) => (prev === 'compact' ? 'comfortable' : 'compact'));
  };

  // Sync hash routing
  useEffect(() => {
    const handleHash = () => {
      const raw = window.location.hash.replace(/^#\/?/, '');
      const [base] = raw.split('?');
      const segment = base?.split('/')[0] ?? '';
      if (segment === 'login') {
        setRoute('login');
      } else if (segment === 'collection') {
        setRoute('collection');
      } else if (segment === 'import') {
        setRoute('import');
      } else if (segment === 'cards') {
        setRoute('cards');
      } else {
        setRoute('collection');
      }
    };

    window.addEventListener('hashchange', handleHash);
    handleHash();
    return () => {
      window.removeEventListener('hashchange', handleHash);
    };
  }, []);

  const navigate = (newRoute: string) => {
    window.location.hash = `#/${newRoute}`;
  };

  // Check auth status on mount
  useEffect(() => {
    async function init() {
      try {
        const meRes = await api.getMe();
        if (meRes?.user) {
          setUser(meRes.user);
          if (
            window.location.hash === '#/login' ||
            window.location.hash === '#/setup' ||
            !window.location.hash
          ) {
            navigate(meRes.user.role === 'admin' ? 'admin' : 'collection');
          }
        } else {
          if (
            !window.location.hash.startsWith('#verify=') &&
            !window.location.hash.startsWith('#reset=')
          )
            navigate('login');
        }
      } catch {
        // Fallback to login
        if (
          !window.location.hash.startsWith('#verify=') &&
          !window.location.hash.startsWith('#reset=')
        )
          navigate('login');
      } finally {
        setAuthChecking(false);
      }

      // Load catalog status
      api
        .getCatalogStatus()
        .then((status) => {
          setCatalogStatus(status);
        })
        .catch(() => undefined);
    }

    void init();
  }, []);

  const handleSignOut = async () => {
    try {
      await api.logout();
    } finally {
      setUser(null);
      navigate('login');
    }
  };

  if (authChecking) {
    return (
      <div className="load" style={{ padding: 40, justifyContent: 'center' }}>
        <span className="spin" aria-hidden="true" /> Starting Arcana…
      </div>
    );
  }

  return (
    <>
      <TopBar
        currentRoute={route}
        onNavigate={navigate}
        user={user}
        onSignOut={() => {
          void handleSignOut();
        }}
        onOpenSettings={() => {
          setSettingsOpen(true);
        }}
        density={density}
        onToggleDensity={toggleDensity}
      />

      <main id="main" tabIndex={-1}>
        {route === 'login' || !user ? (
          <SignInView
            onSuccess={(authedUser) => {
              setUser(authedUser);
              navigate(authedUser.role === 'admin' ? 'admin' : 'cards');
              // Reload catalog status once signed in
              api
                .getCatalogStatus()
                .then((s) => {
                  setCatalogStatus(s);
                })
                .catch(() => undefined);
            }}
          />
        ) : user.role === 'admin' ? (
          <AdminView />
        ) : route === 'collection' ? (
          <CollectionView />
        ) : route === 'import' ? (
          <ImportView />
        ) : (
          <CardSearchView />
        )}
      </main>

      <Footer catalogStatus={catalogStatus} />

      {settingsOpen && user && (
        <AccountSettingsModal
          density={density}
          onDensityChange={setDensity}
          onClose={() => {
            setSettingsOpen(false);
          }}
        />
      )}
    </>
  );
};
