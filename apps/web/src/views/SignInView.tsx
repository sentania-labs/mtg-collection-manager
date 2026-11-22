import React, { useEffect, useState } from 'react';
import { api, type User } from '../api/client';

interface SignInViewProps {
  onSuccess: (user: User) => void;
  actionLink: { purpose: 'verify' | 'reset'; token: string } | null;
  initialRegister: boolean;
  onCloseLink: () => void;
  onActionComplete: () => Promise<void>;
}
type Mode = 'login' | 'register' | 'forgot' | 'resend' | 'verify' | 'reset';
export const SignInView: React.FC<SignInViewProps> = ({
  onSuccess,
  actionLink,
  initialRegister,
  onCloseLink,
  onActionComplete,
}) => {
  const [mode, setMode] = useState<Mode>(
    actionLink?.purpose ?? (initialRegister ? 'register' : 'login'),
  );
  const token = actionLink?.token ?? '';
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
        const result = await api.register(username, password);
        setNotice(
          result.verificationRequired
            ? 'Check your email for a link to confirm your address.'
            : 'Your account is ready, sign in.',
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
        await onActionComplete();
        setMode('login');
        setPassword('');
      }
    } catch (err) {
      setError(
        mode === 'login' && err instanceof Error && 'statusCode' in err && err.statusCode === 401
          ? 'Incorrect details, or your email address is not confirmed yet. Check your email or resend the confirmation.'
          : err instanceof Error
            ? err.message
            : 'Unable to reach the server.',
      );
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
      {mode === 'register' && registration?.enabled && (
        <p>
          {registration.verificationRequired
            ? 'We will email you a verification link.'
            : 'Email verification is not required.'}
        </p>
      )}
      {error && (
        <div className="note e" role="alert">
          {error}
          {mode === 'login' && registration?.mailConfigured && (
            <button
              type="button"
              className="lnk"
              onClick={() => {
                setError('');
                setMode('resend');
              }}
            >
              Resend confirmation
            </button>
          )}
        </div>
      )}
      {notice && (
        <div className="note ok" role="status">
          {notice}
        </div>
      )}
      {mode === 'register' && registration && !registration.enabled ? (
        <p>Registration is closed. Ask the administrator for an account.</p>
      ) : (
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
              <label htmlFor="auth-password">
                {mode === 'reset' ? 'New password' : 'Password'}
              </label>
              <input
                id="auth-password"
                type="password"
                required
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                aria-describedby="password-help"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
              />
              <p id="password-help">Passwords use at least 12 characters.</p>
            </div>
          )}
          <div className="form-acts">
            <button type="submit" className="btn pri" disabled={loading}>
              {loading ? 'Please wait…' : button[mode]}
            </button>
          </div>
        </form>
      )}
      <div className="auth-links">
        {actionLink && mode === 'login' && (
          <button type="button" className="lnk" onClick={onCloseLink}>
            Continue
          </button>
        )}
        {mode !== 'login' && (
          <button
            className="lnk"
            onClick={() => {
              setError('');
              if (actionLink || initialRegister) onCloseLink();
              else setMode('login');
            }}
          >
            Back to sign in
          </button>
        )}
        {mode === 'login' && (
          <>
            {registration && (
              <button
                className="lnk"
                onClick={() => {
                  setError('');
                  setNotice('');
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
