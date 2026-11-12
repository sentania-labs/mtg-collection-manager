import React, { useState } from 'react';
import { api, ApiError, type User } from '../api/client';

interface SignInViewProps {
  needsSetup: boolean;
  onSuccess: (user: User) => void;
}

export const SignInView: React.FC<SignInViewProps> = ({ needsSetup, onSuccess }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      if (needsSetup) {
        const res = await api.setup({ username, password });
        onSuccess(res.user);
      } else {
        const res = await api.login({ username, password });
        onSuccess(res.user);
      }
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        if (err.statusCode === 429 && err.retryAfterSeconds) {
          setError(
            `Too many failed attempts. Please wait ${err.retryAfterSeconds} seconds before trying again.`,
          );
        } else {
          setError(err.message);
        }
      } else {
        setError('Unable to reach the server. Please check your connection.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-box">
      <h1>{needsSetup ? 'First-Start Administrator Setup' : 'Sign in to Arcana'}</h1>
      <p>
        {needsSetup
          ? 'Welcome to Arcana. An initial administrator account is required to manage the installation.'
          : 'Enter your credentials to access your Magic: The Gathering collection and catalog.'}
      </p>

      {error && (
        <div className="note e" role="alert" style={{ marginBottom: 12 }}>
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
      >
        <div className="form-grp">
          <label htmlFor="auth-username">Username</label>
          <input
            id="auth-username"
            type="text"
            required
            autoComplete="username"
            autoCapitalize="none"
            spellCheck="false"
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
            }}
            disabled={loading}
          />
        </div>

        <div className="form-grp">
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            required
            autoComplete={needsSetup ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            disabled={loading}
          />
        </div>

        <div className="form-acts">
          <button type="submit" className="btn pri" disabled={loading}>
            {loading ? (
              <>
                <span className="spin" aria-hidden="true" />{' '}
                {needsSetup ? 'Creating administrator…' : 'Signing in…'}
              </>
            ) : needsSetup ? (
              'Create administrator'
            ) : (
              'Sign in'
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
