import React, { useEffect, useState } from 'react';
import {
  api,
  type User,
  type SettingItem,
  type SmtpSettings,
  type AuditEvent,
} from '../api/client';

const emptySmtp: SmtpSettings = {
  host: '',
  port: 587,
  security: 'starttls',
  username: '',
  from: '',
  baseUrl: '',
};
export function AdminView() {
  const [tab, setTab] = useState<'users' | 'settings' | 'audit'>('users');
  const [users, setUsers] = useState<User[]>([]);
  const [settings, setSettings] = useState<SettingItem[]>([]);
  const [smtp, setSmtp] = useState<SmtpSettings>(emptySmtp);
  const [configured, setConfigured] = useState(false);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [search, setSearch] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'user' | 'admin'>('user');
  const [testTo, setTestTo] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const refresh = async () => {
    const [u, s, m, a] = await Promise.all([
      api.listUsers(),
      api.getAdminSettings(),
      api.getSmtp(),
      api.getAudit(),
    ]);
    setUsers(u.users);
    setSettings(s);
    setConfigured(!!m.smtp);
    setSmtp(m.smtp ?? emptySmtp);
    setEvents(a.events);
  };
  useEffect(() => {
    void refresh().catch((e: unknown) => {
      setError(e instanceof Error ? e.message : 'Unable to load administration.');
    });
  }, []);
  const run = async (work: () => Promise<unknown>, success: string) => {
    setError('');
    setMessage('');
    try {
      await work();
      await refresh();
      setMessage(success);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Operation failed.');
    }
  };
  const setting = (key: string) => settings.find((s) => s.key === key)?.value === true;
  return (
    <div className="admin-page" style={{ maxWidth: 1100, margin: '0 auto', padding: 20 }}>
      <h1>Administration</h1>
      <nav aria-label="Administration" className="admin-tabs">
        {(['users', 'settings', 'audit'] as const).map((name) => (
          <button
            className="btn"
            key={name}
            type="button"
            aria-pressed={tab === name}
            onClick={() => {
              setTab(name);
            }}
          >
            {name === 'audit' ? 'Audit log' : name.charAt(0).toUpperCase() + name.slice(1)}
          </button>
        ))}
      </nav>
      {error && (
        <p className="note e" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="note ok" role="status">
          {message}
        </p>
      )}
      {tab === 'users' && (
        <section>
          <h2>Users</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await api.createUser(username, password, role);
                setUsername('');
                setPassword('');
              }, 'User created.');
            }}
          >
            <h3>Create user</h3>
            <div className="admin-fields">
              <label>
                Username or email
                <input
                  required
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                  }}
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  minLength={12}
                  required
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                  }}
                />
              </label>
              <label>
                Role
                <select
                  value={role}
                  onChange={(e) => {
                    setRole(e.target.value as 'user' | 'admin');
                  }}
                >
                  <option value="user">User</option>
                  <option value="admin">Administrator</option>
                </select>
              </label>
              <button className="btn pri">Create</button>
            </div>
          </form>
          <label>
            Search users
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
            />
          </label>
          <div className="admin-list">
            {users
              .filter((u) => u.username.includes(search.toLowerCase()))
              .map((u) => (
                <article className="admin-card" key={u.id}>
                  <strong>{u.username}</strong>
                  <span>
                    {u.role === 'admin' ? 'Administrator' : 'User'} ·{' '}
                    {u.disabled ? 'Disabled' : 'Enabled'} ·{' '}
                    {u.emailVerified ? 'Email verified' : 'Email not verified'}
                  </span>
                  <div className="admin-actions">
                    <button
                      className="btn"
                      onClick={() =>
                        void run(
                          () => api.updateUser(u.id, { disabled: !u.disabled }),
                          'User updated.',
                        )
                      }
                    >
                      {u.disabled ? 'Enable' : 'Disable'}
                    </button>
                    <button
                      className="btn"
                      onClick={() =>
                        void run(
                          () =>
                            api.updateUser(u.id, { role: u.role === 'admin' ? 'user' : 'admin' }),
                          'Role updated.',
                        )
                      }
                    >
                      {u.role === 'admin' ? 'Make user' : 'Make administrator'}
                    </button>
                    <button
                      className="btn"
                      onClick={() => {
                        const next = window.prompt(
                          `New password for ${u.username} (at least 12 characters):`,
                        );
                        if (next)
                          void run(() => api.resetUserPassword(u.id, next), 'Password reset.');
                      }}
                    >
                      Reset password
                    </button>
                    {!u.emailVerified && (
                      <>
                        <button
                          className="btn"
                          onClick={() =>
                            void run(
                              () => api.resendVerification(u.id),
                              'Verification message sent.',
                            )
                          }
                        >
                          Resend verification
                        </button>
                        <button
                          className="btn"
                          onClick={() =>
                            void run(() => api.markUserVerified(u.id), 'Email marked as verified.')
                          }
                        >
                          Mark as verified
                        </button>
                      </>
                    )}
                  </div>
                </article>
              ))}
          </div>
        </section>
      )}
      {tab === 'settings' && (
        <section>
          <h2>Registration</h2>
          <label>
            <input
              type="checkbox"
              checked={setting('registration.enabled')}
              onChange={(e) =>
                void run(
                  () => api.updateAdminSetting('registration.enabled', e.target.checked),
                  'Registration setting saved.',
                )
              }
            />{' '}
            Allow registration
          </label>
          <br />
          <label>
            <input
              type="checkbox"
              checked={setting('registration.require_verification')}
              disabled={!smtp.tested && !setting('registration.require_verification')}
              onChange={(e) =>
                void run(
                  () =>
                    api.updateAdminSetting('registration.require_verification', e.target.checked),
                  'Verification setting saved.',
                )
              }
            />{' '}
            Require email verification
          </label>
          {!smtp.tested && (
            <p>SMTP is not configured and tested. Registration works without email verification.</p>
          )}
          <h2>SMTP connection</h2>
          <p>
            Save and send a test message before requiring verification. Turn off required
            verification before changing this connection.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api.saveSmtp(smtp), 'SMTP settings saved. Send a test message.');
            }}
            className="admin-fields"
          >
            <label>
              Host
              <input
                required
                value={smtp.host}
                onChange={(e) => {
                  setSmtp({ ...smtp, host: e.target.value });
                }}
              />
            </label>
            <label>
              Port
              <input
                required
                type="number"
                min={1}
                max={65535}
                value={smtp.port}
                onChange={(e) => {
                  setSmtp({ ...smtp, port: Number(e.target.value) });
                }}
              />
            </label>
            <label>
              Security
              <select
                value={smtp.security}
                onChange={(e) => {
                  setSmtp({ ...smtp, security: e.target.value as SmtpSettings['security'] });
                }}
              >
                <option value="starttls">STARTTLS</option>
                <option value="tls">TLS</option>
                <option value="none">None</option>
              </select>
            </label>
            <label>
              Username
              <input
                value={smtp.username}
                onChange={(e) => {
                  setSmtp({ ...smtp, username: e.target.value });
                }}
              />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete="new-password"
                placeholder={smtp.passwordSet ? 'Leave blank to keep current password' : ''}
                value={smtp.password ?? ''}
                onChange={(e) => {
                  setSmtp({ ...smtp, password: e.target.value || undefined });
                }}
              />
            </label>
            <label>
              From address
              <input
                required
                type="email"
                value={smtp.from}
                onChange={(e) => {
                  setSmtp({ ...smtp, from: e.target.value });
                }}
              />
            </label>
            <label>
              Public Arcana URL
              <input
                required
                type="url"
                value={smtp.baseUrl}
                onChange={(e) => {
                  setSmtp({ ...smtp, baseUrl: e.target.value });
                }}
              />
            </label>
            <button className="btn pri">Save SMTP</button>
          </form>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api.testSmtp(testTo), 'Test message sent.');
            }}
            className="admin-fields"
          >
            <label>
              Test recipient
              <input
                required
                type="email"
                value={testTo}
                onChange={(e) => {
                  setTestTo(e.target.value);
                }}
              />
            </label>
            <button className="btn" disabled={!configured}>
              Send test message
            </button>
          </form>
          {smtp.tested && <p>SMTP test succeeded.</p>}
          <h2>Other installation settings</h2>
          <div className="admin-fields">
            {settings
              .filter((item) => !item.key.startsWith('registration.'))
              .map((item) => (
                <label key={item.key} title={item.description}>
                  {item.key}
                  {typeof item.value === 'number' ? (
                    <input
                      type="number"
                      defaultValue={item.value}
                      key={`${item.key}-${String(item.value)}`}
                      onBlur={(e) => {
                        const next = Number(e.target.value);
                        if (e.target.value && next !== item.value)
                          void run(() => api.updateAdminSetting(item.key, next), 'Setting saved.');
                      }}
                    />
                  ) : (
                    <select
                      value={String(item.value)}
                      onChange={(e) => {
                        void run(
                          () => api.updateAdminSetting(item.key, e.target.value),
                          'Setting saved.',
                        );
                      }}
                    >
                      {(item.key === 'log.level'
                        ? ['debug', 'info', 'warn', 'error']
                        : ['off', 'daily', 'weekly']
                      ).map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
              ))}
          </div>
        </section>
      )}
      {tab === 'audit' && (
        <section>
          <h2>Audit log</h2>
          <div className="admin-list">
            {events.map((event) => (
              <article className="admin-card" key={event.id}>
                <strong>{event.action}</strong>
                <span>
                  {new Date(event.occurredAt).toLocaleString()} · Actor {event.actorId}
                </span>
                <span>
                  {event.targetType} {event.targetId}
                </span>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
