import React, { useEffect, useState } from 'react';
import { api, ApiError, type SettingItem, type User } from '../api/client';

interface AccountSettingsModalProps {
  user: User;
  density: 'compact' | 'comfortable';
  onDensityChange: (density: 'compact' | 'comfortable') => void;
  onClose: () => void;
}

export const AccountSettingsModal: React.FC<AccountSettingsModalProps> = ({
  user,
  density,
  onDensityChange,
  onClose,
}) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordLoading, setPasswordLoading] = useState(false);

  // Admin settings state
  const [adminSettings, setAdminSettings] = useState<SettingItem[] | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminSuccess, setAdminSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (user.role === 'admin') {
      setAdminLoading(true);
      api
        .getAdminSettings()
        .then((settings) => {
          setAdminSettings(settings);
        })
        .catch((err: unknown) => {
          setAdminError(err instanceof Error ? err.message : 'Failed to load settings');
        })
        .finally(() => {
          setAdminLoading(false);
        });
    }
  }, [user.role]);

  // Handle escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const handlePasswordSubmit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(false);
    setPasswordLoading(true);

    try {
      await api.changePassword(currentPassword, newPassword);
      setPasswordSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setPasswordError(err.message);
      } else {
        setPasswordError('Failed to change password.');
      }
    } finally {
      setPasswordLoading(false);
    }
  };

  const handleUpdateSetting = async (key: string, val: unknown) => {
    setAdminError(null);
    setAdminSuccess(null);
    try {
      await api.updateAdminSetting(key, val);
      setAdminSuccess(`Setting ${key} updated.`);
      setAdminSettings((prev) =>
        prev ? prev.map((s) => (s.key === key ? { ...s, value: val } : s)) : null,
      );
    } catch (err: unknown) {
      setAdminError(err instanceof Error ? err.message : 'Failed to update setting');
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-body">
        <div className="modal-header">
          <h2 id="settings-modal-title">Settings</h2>
          <button className="lnk" onClick={onClose} aria-label="Close settings">
            ✕
          </button>
        </div>

        <section style={{ marginBottom: 20 }}>
          <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Interface Preferences</h3>
          <div className="tb" style={{ padding: 0 }}>
            <span className="mut">Row density:</span>
            <span className="seg" role="group" aria-label="Row density">
              <button
                type="button"
                aria-pressed={density === 'compact'}
                onClick={() => {
                  onDensityChange('compact');
                }}
              >
                Compact
              </button>
              <button
                type="button"
                aria-pressed={density === 'comfortable'}
                onClick={() => {
                  onDensityChange('comfortable');
                }}
              >
                Comfortable
              </button>
            </span>
          </div>
        </section>

        <section style={{ marginBottom: 20 }}>
          <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Change Password</h3>
          <p className="dim" style={{ fontSize: 12, margin: '0 0 8px' }}>
            Changing your password signs out all other sessions.
          </p>

          {passwordSuccess && (
            <div className="note" style={{ color: 'var(--add)', marginBottom: 8 }}>
              Password updated successfully.
            </div>
          )}
          {passwordError && (
            <div className="note e" role="alert" style={{ marginBottom: 8 }}>
              {passwordError}
            </div>
          )}

          <form
            onSubmit={(e) => {
              void handlePasswordSubmit(e);
            }}
          >
            <div className="form-grp">
              <label htmlFor="set-curr-pass">Current password</label>
              <input
                id="set-curr-pass"
                type="password"
                required
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                }}
              />
            </div>
            <div className="form-grp">
              <label htmlFor="set-new-pass">New password</label>
              <input
                id="set-new-pass"
                type="password"
                required
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                }}
              />
            </div>
            <button type="submit" className="btn pri" disabled={passwordLoading}>
              {passwordLoading ? 'Updating…' : 'Update password'}
            </button>
          </form>
        </section>

        {user.role === 'admin' && (
          <section>
            <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Administrator Settings</h3>
            {adminLoading && <div className="load">Loading runtime settings…</div>}
            {adminError && <div className="note e">{adminError}</div>}
            {adminSuccess && <div className="note ok">{adminSuccess}</div>}

            {adminSettings && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {adminSettings.map((s) => (
                  <div
                    key={s.key}
                    style={{
                      borderBottom: '1px solid var(--line2)',
                      paddingBottom: 8,
                      fontSize: 12,
                    }}
                  >
                    <div style={{ fontWeight: 700, color: 'var(--tx)' }}>{s.key}</div>
                    <div className="mut" style={{ marginBottom: 4 }}>
                      {s.description}
                    </div>
                    {s.key === 'log.level' ? (
                      <select
                        value={String(s.value)}
                        aria-label={`Setting: ${s.key}`}
                        onChange={(e) => {
                          void handleUpdateSetting(s.key, e.target.value);
                        }}
                      >
                        {['debug', 'info', 'warn', 'error'].map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {lvl}
                          </option>
                        ))}
                      </select>
                    ) : s.key === 'catalog.sync_schedule' ? (
                      <select
                        value={String(s.value)}
                        aria-label={`Setting: ${s.key}`}
                        onChange={(e) => {
                          void handleUpdateSetting(s.key, e.target.value);
                        }}
                      >
                        {['off', 'daily', 'weekly'].map((sched) => (
                          <option key={sched} value={sched}>
                            {sched}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          type="number"
                          defaultValue={Number(s.value)}
                          aria-label={`Setting: ${s.key}`}
                          style={{ width: 100 }}
                          onBlur={(e) => {
                            const val = Number(e.target.value);
                            if (!Number.isNaN(val) && val !== s.value) {
                              void handleUpdateSetting(s.key, val);
                            }
                          }}
                        />
                        <span className="dim">default: {String(s.default)}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
