import React, { useEffect, useState } from 'react';
import { api, type User } from '../api/client';

interface SignInViewProps {
  onSuccess: (user: User) => void;
}
type Mode = 'login' | 'register' | 'forgot' | 'resend' | 'verify' | 'reset';
export const SignInView: React.FC<SignInViewProps> = ({ onSuccess }) => {
  const [mode, setMode] = useState<Mode>('login');
  const [token, setToken] = useState('');
  useEffect(() => {
    const readLink = () => {
      const hash = window.location.hash;
      const purpose = hash.startsWith('#verify=')
        ? 'verify'
        : hash.startsWith('#reset=')
          ? 'reset'
          : null;
      if (purpose) {
        setToken(hash.slice(hash.indexOf('=') + 1));
        setMode(purpose);
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    };
    readLink();
    window.addEventListener('hashchange', readLink);
    return () => {
      window.removeEventListener('hashchange', readLink);
    };
  }, []);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [registration, setRegistration] = useState<{
    enabled: boolean;
    verificationRequired: boolean;
    mailConfigured: boolean;
  } | null>(null);
  useEffect(() => {
    void api
      .registration()
      .then(setRegistration)
      .catch(() => undefined);
  }, []);
  const submit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setLoading(true);
    try {
      if (mode === 'login') {
        const result = await api.login({ username, password });
        onSuccess(result.user);
      } else if (mode === 'register') {
        await api.register(username, password);
        setNotice(
          'If registration is available, you can sign in or follow the verification email if required.',
        );
        setMode('login');
      } else if (mode === 'forgot' || mode === 'resend') {
        await api.requestLink(username, mode === 'forgot' ? 'reset' : 'verify');
        setNotice('If the account is eligible, an email has been sent.');
        setMode('login');
      } else {
        await api.consumeLink(token, mode, mode === 'reset' ? password : undefined);
        setNotice(
          mode === 'verify'
            ? 'Email verified. You can sign in now.'
            : 'Password changed. You can sign in now.',
        );
        setMode('login');
        setPassword('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach the server.');
    } finally {
      setLoading(false);
    }
  };
  const title: Record<Mode, string> = {
    login: 'Sign in to Arcana',
    register: 'Create an account',
    forgot: 'Reset password',
    resend: 'Resend verification',
    verify: 'Verify email',
    reset: 'Choose a new password',
  };
  const button: Record<Mode, string> = {
    login: 'Sign in',
    register: 'Register',
    forgot: 'Send reset link',
    resend: 'Send verification link',
    verify: 'Verify email',
    reset: 'Change password',
  };
  return (
    <div className="auth-box">
      <h1>{title[mode]}</h1>
      {mode === 'register' && (
        <p>
          {registration?.verificationRequired
            ? 'We will email you a verification link.'
            : 'Email verification is not required.'}
        </p>
      )}
      {error && (
        <div className="note e" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="note ok" role="status">
          {notice}
        </div>
      )}
      <form onSubmit={(e) => void submit(e)}>
        {!['verify', 'reset'].includes(mode) && (
          <div className="form-grp">
            <label htmlFor="auth-username">
              {mode === 'login' ? 'Username or email' : 'Email address'}
            </label>
            <input
              id="auth-username"
              type={mode === 'login' ? 'text' : 'email'}
              required
              autoComplete="username"
              autoCapitalize="none"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
              }}
            />
          </div>
        )}
        {['login', 'register', 'reset'].includes(mode) && (
          <div className="form-grp">
            <label htmlFor="auth-password">{mode === 'reset' ? 'New password' : 'Password'}</label>
            <input
              id="auth-password"
              type="password"
              required
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </div>
        )}
        <div className="form-acts">
          <button type="submit" className="btn pri" disabled={loading}>
            {loading ? 'Please wait…' : button[mode]}
          </button>
        </div>
      </form>
      <div className="auth-links">
        {mode !== 'login' && (
          <button
            className="lnk"
            onClick={() => {
              setError('');
              setMode('login');
            }}
          >
            Back to sign in
          </button>
        )}
        {mode === 'login' && (
          <>
            {registration?.enabled && (
              <button
                className="lnk"
                onClick={() => {
                  setMode('register');
                }}
              >
                Create an account
              </button>
            )}
            {registration?.mailConfigured && (
              <>
                <button
                  className="lnk"
                  onClick={() => {
                    setMode('forgot');
                  }}
                >
                  Forgot password?
                </button>
                <button
                  className="lnk"
                  onClick={() => {
                    setMode('resend');
                  }}
                >
                  Resend verification
                </button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
};
