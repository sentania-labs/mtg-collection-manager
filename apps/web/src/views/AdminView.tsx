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
const SETTING_LABELS: Record<string, { label: string; help: string }> = {
  'session.lifetime_hours': {
    label: 'Session lifetime (hours)',
    help: 'How long someone stays signed in.',
  },
  'log.level': { label: 'Server log detail', help: 'Minimum severity recorded in server logs.' },
  'network.trusted_proxy_hops': {
    label: 'Trusted reverse proxies (count)',
    help: 'Number of trusted proxies in front of Arcana.',
  },
  'catalog.sync_schedule': {
    label: 'Card data refresh schedule',
    help: 'How often Arcana checks for new card data.',
  },
  'catalog.sync_hour_utc': {
    label: 'Card data refresh hour (UTC)',
    help: 'Hour of the day when the scheduled refresh starts.',
  },
  'catalog.image_cache_max_mb': {
    label: 'Card image cache limit (MB)',
    help: 'Maximum space used to cache card images.',
  },
  'decks.auto_revision_idle_minutes': {
    label: 'Automatic deck revision wait (minutes)',
    help: 'How long to wait after edits before saving a revision.',
  },
  'registration.enabled': {
    label: 'Registration',
    help: 'Whether people can create their own accounts.',
  },
  'registration.require_verification': {
    label: 'Required email confirmation',
    help: 'Whether new accounts must confirm their email.',
  },
};
const EVENT_LABELS: Record<string, string> = {
  'admin.bootstrap': 'Administrator created',
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'user.registered': 'Account registered',
  'user.created': 'Account created',
  'user.updated': 'Account updated',
  'account.password_changed': 'Password changed',
  'user.password_reset': 'Password reset by administrator',
  'user.password_reset_by_email': 'Password reset by email',
  'user.password_reset_link_sent': 'Password reset link sent',
  'user.email_verified': 'Email confirmed',
  'user.verification_resent': 'Confirmation email sent',
  'setting.updated': 'Setting changed',
  'smtp.updated': 'Email connection changed',
  'smtp.tested': 'Email connection tested',
  'catalog.sync_requested': 'Card refresh requested',
  'catalog.image_cache_cleared': 'Card image cache cleared',
};
export function AdminView() {
  const [tab, setTab] = useState<'users' | 'settings' | 'audit'>('users');
  const [users, setUsers] = useState<User[]>([]);
  const [settings, setSettings] = useState<SettingItem[]>([]);
  const [smtp, setSmtp] = useState<SmtpSettings>(emptySmtp);
  const [configured, setConfigured] = useState(false);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [auditActor, setAuditActor] = useState('');
  const [auditAction, setAuditAction] = useState('');
  const [auditCursors, setAuditCursors] = useState<string[]>([]);
  const [resetUser, setResetUser] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [search, setSearch] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'user' | 'admin'>('user');
  const [testTo, setTestTo] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const refresh = async () => {
    const [u, s, m] = await Promise.all([api.listUsers(), api.getAdminSettings(), api.getSmtp()]);
    setUsers(u.users);
    setSettings(s);
    setConfigured(!!m.smtp);
    setSmtp(m.smtp ?? emptySmtp);
  };
  useEffect(() => {
    void refresh().catch((e: unknown) => {
      setError(e instanceof Error ? e.message : 'Unable to load administration.');
    });
  }, []);
  useEffect(() => {
    if (tab !== 'audit') return;
    let live = true;
    void api
      .getAudit({
        before: auditCursors.at(-1),
        actorId: auditActor || undefined,
        action: auditAction || undefined,
      })
      .then((result) => {
        if (live) setEvents(result.events);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : 'Unable to load audit log.');
      });
    return () => {
      live = false;
    };
  }, [tab, auditActor, auditAction, auditCursors]);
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
                Password (at least 12 characters)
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
                        setResetUser(resetUser === u.id ? null : u.id);
                        setResetPassword('');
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
                  {resetUser === u.id && (
                    <div className="admin-card">
                      <h3>Reset password for {u.username}</h3>
                      {configured && u.username.includes('@') && !u.disabled && (
                        <button
                          className="btn pri"
                          type="button"
                          onClick={() =>
                            void run(() => api.sendUserReset(u.id), 'Password reset link sent.')
                          }
                        >
                          Send a reset link
                        </button>
                      )}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void run(async () => {
                            await api.resetUserPassword(u.id, resetPassword);
                            setResetPassword('');
                            setResetUser(null);
                          }, 'Password reset.');
                        }}
                      >
                        <label>
                          Set a new password (at least 12 characters)
                          <input
                            type="password"
                            minLength={12}
                            required
                            value={resetPassword}
                            onChange={(e) => {
                              setResetPassword(e.target.value);
                            }}
                          />
                        </label>
                        <button className="btn" type="submit">
                          Set password
                        </button>
                      </form>
                    </div>
                  )}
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
          <p>Let people create their own accounts.</p>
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
          <p>Ask new users to confirm their email before signing in.</p>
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
              SMTP host
              <small>The address of your email server.</small>
              <input
                required
                value={smtp.host}
                onChange={(e) => {
                  setSmtp({ ...smtp, host: e.target.value });
                }}
              />
            </label>
            <label>
              SMTP port
              <small>The port used by your email server.</small>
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
              Connection security
              <small>Choose the security required by your email server.</small>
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
              SMTP username
              <small>Leave blank if the server does not require a username.</small>
              <input
                value={smtp.username}
                onChange={(e) => {
                  setSmtp({ ...smtp, username: e.target.value });
                }}
              />
            </label>
            <label>
              SMTP password
              <small>Leave blank to keep the saved password.</small>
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
              <small>The email address shown as the sender.</small>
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
              <small>The address people use to open emailed links.</small>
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
              <small>Send a test message to this email address.</small>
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
          {[false, true].map((advanced) => {
            const items = settings.filter(
              (item) =>
                !item.key.startsWith('registration.') &&
                ['log.level', 'network.trusted_proxy_hops'].includes(item.key) === advanced,
            );
            const fields = (
              <div className="admin-fields">
                {items.map((item) => {
                  const meta = SETTING_LABELS[item.key] ?? {
                    label: 'Installation setting',
                    help: item.description,
                  };
                  return (
                    <label key={item.key}>
                      {meta.label}
                      <small>{meta.help}</small>
                      {typeof item.value === 'number' ? (
                        <input
                          type="number"
                          defaultValue={item.value}
                          key={`${item.key}-${String(item.value)}`}
                          onBlur={(e) => {
                            const next = Number(e.target.value);
                            if (e.target.value && next !== item.value)
                              void run(
                                () => api.updateAdminSetting(item.key, next),
                                'Setting saved.',
                              );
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
                  );
                })}
              </div>
            );
            return advanced ? (
              <details key="advanced">
                <summary>Advanced</summary>
                {fields}
              </details>
            ) : (
              <React.Fragment key="standard">{fields}</React.Fragment>
            );
          })}
        </section>
      )}
      {tab === 'audit' && (
        <section>
          <h2>Audit log</h2>
          <div className="admin-fields">
            <label>
              Person
              <select
                value={auditActor}
                onChange={(e) => {
                  setAuditActor(e.target.value);
                  setAuditCursors([]);
                }}
              >
                <option value="">Everyone</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.username}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Event type
              <select
                value={auditAction}
                onChange={(e) => {
                  setAuditAction(e.target.value);
                  setAuditCursors([]);
                }}
              >
                <option value="">All events</option>
                {Object.entries(EVENT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="admin-list">
            {events.slice(0, 20).map((event) => {
              const actor =
                users.find((u) => u.id === event.actorId)?.username ?? 'Unknown account';
              const target =
                event.targetType === 'user'
                  ? (users.find((u) => u.id === event.targetId)?.username ?? 'Unknown account')
                  : event.targetType === 'setting'
                    ? (SETTING_LABELS[event.targetId ?? '']?.label ?? 'Email connection')
                    : null;
              const detail =
                event.detail && typeof event.detail === 'object'
                  ? (event.detail as Record<string, unknown>)
                  : {};
              const change =
                event.action === 'user.updated'
                  ? `${detail.disabled === true ? 'Disabled' : detail.disabled === false ? 'Enabled' : ''}${typeof detail.role === 'string' ? `; role: ${detail.role === 'admin' ? 'administrator' : 'user'}` : ''}`
                  : event.action === 'setting.updated' &&
                      ['string', 'number', 'boolean'].includes(typeof detail.value)
                    ? `Value: ${String(detail.value)}`
                    : '';
              return (
                <article className="admin-card" key={event.id}>
                  <strong>
                    {EVENT_LABELS[event.action] ?? event.action.replace(/[._]/g, ' ')}
                  </strong>
                  <span>
                    {new Date(event.occurredAt).toLocaleString()} · {actor}
                  </span>
                  {target && <span>For: {target}</span>}
                  {change && <span>{change}</span>}
                </article>
              );
            })}
          </div>
          {!events.length && <p>No events match these filters.</p>}
          <div className="admin-actions">
            <button
              className="btn"
              disabled={!auditCursors.length}
              onClick={() => {
                setAuditCursors((prev) => prev.slice(0, -1));
              }}
            >
              Previous
            </button>
            <button
              className="btn"
              disabled={events.length <= 20}
              onClick={() => {
                const last = events[19];
                if (last) setAuditCursors((prev) => [...prev, last.id]);
              }}
            >
              Next
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
