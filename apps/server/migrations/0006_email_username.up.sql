ALTER TABLE app_user DROP CONSTRAINT app_user_username_format;
ALTER TABLE app_user ADD CONSTRAINT app_user_username_format CHECK (
  length(username) BETWEEN 3 AND 254 AND (
    username ~ '^[a-z0-9][a-z0-9._-]*$' OR
    username ~ $email$^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$$email$
  )
);
