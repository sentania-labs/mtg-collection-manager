import React, { useEffect, useState } from 'react';
import { api, type CatalogStatus, type User } from './api/client';
import { AccountSettingsModal } from './components/AccountSettingsModal';
import { Footer } from './components/Footer';
import { TopBar } from './components/TopBar';
import { CardSearchView } from './views/CardSearchView';
import { SignInView } from './views/SignInView';

export const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [route, setRoute] = useState<string>('cards');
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
      const hash = window.location.hash.replace(/^#\/?/, '').split('/')[0] ?? '';
      if (hash === 'setup') {
        setRoute('setup');
      } else if (hash === 'login') {
        setRoute('login');
      } else {
        setRoute('cards');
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

  // Check auth and setup status on mount
  useEffect(() => {
    async function init() {
      try {
        const setupRes = await api.getSetupStatus().catch(() => ({ needsSetup: false }));
        setNeedsSetup(setupRes.needsSetup);

        const meRes = await api.getMe();
        if (meRes?.user) {
          setUser(meRes.user);
          if (window.location.hash === '#/login' || window.location.hash === '#/setup') {
            navigate('cards');
          }
        } else if (setupRes.needsSetup) {
          navigate('setup');
        } else if (window.location.hash !== '#/setup') {
          navigate('login');
        }
      } catch {
        // Fallback to login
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
        {route === 'login' || route === 'setup' || (!user && !needsSetup) ? (
          <SignInView
            needsSetup={needsSetup || route === 'setup'}
            onSuccess={(authedUser) => {
              setUser(authedUser);
              setNeedsSetup(false);
              navigate('cards');
              // Reload catalog status once signed in
              api
                .getCatalogStatus()
                .then((s) => {
                  setCatalogStatus(s);
                })
                .catch(() => undefined);
            }}
          />
        ) : (
          <CardSearchView />
        )}
      </main>

      <Footer catalogStatus={catalogStatus} />

      {settingsOpen && user && (
        <AccountSettingsModal
          user={user}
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
