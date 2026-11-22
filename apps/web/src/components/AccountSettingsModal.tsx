import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';

interface AccountSettingsModalProps {
  density: 'compact' | 'comfortable';
  onDensityChange: (density: 'compact' | 'comfortable') => void;
  onClose: () => void;
}

export const AccountSettingsModal: React.FC<AccountSettingsModalProps> = ({
  density,
  onDensityChange,
  onClose,
}) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordLoading, setPasswordLoading] = useState(false);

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
              <label htmlFor="set-curr-pass">Current password (at least 12 characters)</label>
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
              <label htmlFor="set-new-pass">New password (at least 12 characters)</label>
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
      </div>
    </div>
  );
};
