-- Rollback requires renaming accounts that do not fit the old constraint first.
ALTER TABLE app_user DROP CONSTRAINT app_user_username_format;
ALTER TABLE app_user ADD CONSTRAINT app_user_username_format CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,31}$');
