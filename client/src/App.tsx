import { useCallback, useEffect, useState } from 'react';
import { AuthStatus, getAuthStatus } from './api/auth';
import { LoginScreen } from './components/auth/LoginScreen';
import { SetupScreen } from './components/auth/SetupScreen';
import { AppShell } from './components/layout/AppShell';
import { PublicShareView } from './components/share/PublicShareView';

function parseShareToken(): string | null {
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw.startsWith('share=')) return null;
  try {
    const token = decodeURIComponent(raw.slice(6)).trim();
    return token || null;
  } catch {
    return null;
  }
}

export function App() {
  const [shareToken, setShareToken] = useState<string | null>(() => parseShareToken());
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onHash = () => setShareToken(parseShareToken());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      setError(null);
      const next = await getAuthStatus();
      setStatus(next);
    } catch {
      setError('Unable to connect to the Home Ops backend.');
    }
  }, []);

  useEffect(() => {
    if (!shareToken) {
      refreshStatus();
    }
  }, [refreshStatus, shareToken]);

  if (shareToken) {
    return (
      <PublicShareView
        token={shareToken}
        onExit={() => {
          setStatus(null);
          window.location.hash = '';
          setShareToken(null);
        }}
      />
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 px-4 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <p className="mb-4 text-sm text-red-600 dark:text-red-400">{error}</p>
        <button
          type="button"
          onClick={refreshStatus}
          className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-600 dark:bg-slate-950 dark:text-slate-400">
        Loading Home Ops...
      </div>
    );
  }

  if (!status.initialized) {
    return (
      <SetupScreen
        onSuccess={() => {
          void refreshStatus();
        }}
      />
    );
  }

  if (!status.authenticated || !status.username) {
    return (
      <LoginScreen
        onSuccess={() => {
          void refreshStatus();
        }}
      />
    );
  }

  return (
    <AppShell
      username={status.username}
      role={status.role ?? 'viewer'}
      version={status.version}
      onLoggedOut={() =>
        setStatus({
          initialized: true,
          authenticated: false,
          username: null,
          role: null,
          is_owner: false,
          version: null,
        })
      }
    />
  );
}

export default App;
