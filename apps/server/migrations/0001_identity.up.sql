-- Identity: accounts, sessions, settings, audit, and the database roles that
-- enforce ownership. See docs/adr/0002-ownership-enforcement.md.

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
-- arcana_app is the role every request runs as. It owns nothing, cannot log in,
-- and does not bypass row-level security. The role that runs migrations (the
-- one in DATABASE_URL) owns the tables and switches to arcana_app for all
-- request work.
--
-- Roles are cluster-wide, so another Arcana database on the same server may
-- have created it already. Sharing the name is safe: see app_session_is_trusted
-- below for why a login from one installation gets nothing from another.
DO $$
BEGIN
  CREATE ROLE arcana_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
EXCEPTION
  WHEN duplicate_object OR unique_violation THEN NULL;
END
$$;

-- The migrating role must be able to SET ROLE arcana_app. A role created by a
-- non-superuser does not get that automatically (PostgreSQL 16 and later).
DO $$
BEGIN
  IF NOT pg_has_role(current_user, 'arcana_app', 'SET') THEN
    EXECUTE format('GRANT arcana_app TO %I WITH SET TRUE, INHERIT FALSE', current_user);
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'role arcana_app exists but % may not switch to it', current_user
      USING HINT = format(
        'As a superuser, run: GRANT arcana_app TO %I WITH SET TRUE, INHERIT FALSE;', current_user);
END
$$;

GRANT USAGE ON SCHEMA public TO arcana_app;
GRANT SELECT ON schema_migration TO arcana_app;

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------
CREATE TABLE app_user (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  username             text        NOT NULL,
  role                 text        NOT NULL,
  password_hash        text        NOT NULL,
  disabled_at          timestamptz,
  -- Sessions created before this instant are no longer honoured. Moved forward
  -- when an administrator resets the password or disables the account.
  sessions_valid_after timestamptz NOT NULL DEFAULT now(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_user_username_key UNIQUE (username),
  CONSTRAINT app_user_username_format CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'),
  CONSTRAINT app_user_role_check CHECK (role IN ('admin', 'user'))
);

-- ---------------------------------------------------------------------------
-- Actor context
-- ---------------------------------------------------------------------------
-- arcana_app is one role name for the whole PostgreSQL server, so the login
-- role of a second Arcana installation on the same server can also switch to
-- it, and could then connect to this database. Holding the role must therefore
-- not be enough. A session is trusted only when it logged in as (a member of)
-- the role that owns this database's Arcana tables. session_user is the login
-- role; SET ROLE does not change it.
CREATE FUNCTION app_session_is_trusted() RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT pg_catalog.pg_has_role(session_user, c.relowner, 'MEMBER')
  FROM pg_catalog.pg_class c
  WHERE c.oid = 'public.app_user'::pg_catalog.regclass
$$;

-- Every request transaction starts with set_config('app.user_id', <id>, true).
-- With the setting absent, or the session untrusted, this returns NULL, and
-- every policy comparison against NULL is false: no actor, no rows.
--
-- Deliberately plain SQL functions with no SET clause, so the planner can
-- inline them into each policy and evaluate them once per statement.
CREATE FUNCTION app_actor_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT CASE WHEN public.app_session_is_trusted()
    THEN NULLIF(pg_catalog.current_setting('app.user_id', true), '')::pg_catalog.uuid
  END
$$;

-- Whether the current actor is an enabled administrator, read from the table
-- rather than trusted from the application. SECURITY DEFINER so that policies
-- on app_user can call it without recursing into themselves.
CREATE FUNCTION app_actor_is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.app_user u
    WHERE u.id = public.app_actor_id()
      AND u.role = 'admin'
      AND u.disabled_at IS NULL
  )
$$;

-- The one lookup that has to happen before an actor exists: finding the
-- password hash for a username at sign-in. Disabled accounts are not returned.
CREATE FUNCTION auth_login_lookup(p_username text)
RETURNS TABLE (id uuid, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.id, u.password_hash
  FROM public.app_user u
  WHERE u.username = p_username
    AND u.disabled_at IS NULL
    AND public.app_session_is_trusted()
$$;

REVOKE ALL ON FUNCTION app_session_is_trusted() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_actor_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_actor_is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_login_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_session_is_trusted() TO arcana_app;
GRANT EXECUTE ON FUNCTION app_actor_id() TO arcana_app;
GRANT EXECUTE ON FUNCTION app_actor_is_admin() TO arcana_app;
GRANT EXECUTE ON FUNCTION auth_login_lookup(text) TO arcana_app;

-- app_user is the account directory, not a user-owned resource. An account can
-- read and update its own row; an administrator manages all of them. Row-level
-- security is enabled but not forced: the owning role creates the first
-- administrator at startup and owns the two SECURITY DEFINER functions above.
ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;

CREATE POLICY app_user_select ON app_user FOR SELECT TO arcana_app
  USING (id = app_actor_id() OR (SELECT app_actor_is_admin()));

CREATE POLICY app_user_insert ON app_user FOR INSERT TO arcana_app
  WITH CHECK ((SELECT app_actor_is_admin()));

CREATE POLICY app_user_update ON app_user FOR UPDATE TO arcana_app
  USING (id = app_actor_id() OR (SELECT app_actor_is_admin()))
  WITH CHECK (id = app_actor_id() OR (SELECT app_actor_is_admin()));

-- Accounts are disabled, never deleted, so there is no DELETE grant.
GRANT SELECT, INSERT, UPDATE ON app_user TO arcana_app;

-- Row-level security cannot restrict columns. An account may update its own
-- row (to change its password) but must not be able to rename itself, enable
-- itself, or make itself an administrator.
CREATE FUNCTION app_user_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'account id and creation time cannot change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'arcana_app' AND NOT public.app_actor_is_admin() THEN
    IF NEW.username <> OLD.username
       OR NEW.role <> OLD.role
       OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at THEN
      RAISE EXCEPTION 'only an administrator can change an account''s name, role or status'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER app_user_guard BEFORE UPDATE ON app_user
  FOR EACH ROW EXECUTE FUNCTION app_user_guard();

-- ---------------------------------------------------------------------------
-- Sessions: the first owner-scoped table, and the pattern for every later one
-- ---------------------------------------------------------------------------
-- owner_id NOT NULL, row-level security enabled AND forced, one policy that
-- compares owner_id with the actor. No exception for administrators and none
-- for the owning role.
CREATE TABLE session (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid        NOT NULL REFERENCES app_user (id),
  token_hash bytea       NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  user_agent text,
  CONSTRAINT session_token_hash_key UNIQUE (token_hash),
  -- Target for composite foreign keys from child tables, so a child row can
  -- never point at another account's parent.
  CONSTRAINT session_owner_id_id_key UNIQUE (owner_id, id)
);

ALTER TABLE session ENABLE ROW LEVEL SECURITY;
ALTER TABLE session FORCE ROW LEVEL SECURITY;

CREATE POLICY owner_isolation ON session TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());

GRANT SELECT, INSERT, DELETE ON session TO arcana_app;

-- ---------------------------------------------------------------------------
-- Settings: installation-wide configuration edited by administrators
-- ---------------------------------------------------------------------------
-- Only overrides are stored; defaults live in the application. Global, so any
-- trusted session may read it, including the server at startup before any
-- actor exists.
CREATE TABLE app_setting (
  key        text        PRIMARY KEY,
  value      jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid        NOT NULL REFERENCES app_user (id)
);

ALTER TABLE app_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_setting FORCE ROW LEVEL SECURITY;

CREATE POLICY app_setting_select ON app_setting FOR SELECT TO arcana_app
  USING (app_session_is_trusted());

CREATE POLICY app_setting_insert ON app_setting FOR INSERT TO arcana_app
  WITH CHECK ((SELECT app_actor_is_admin()) AND updated_by = app_actor_id());

CREATE POLICY app_setting_update ON app_setting FOR UPDATE TO arcana_app
  USING ((SELECT app_actor_is_admin()))
  WITH CHECK ((SELECT app_actor_is_admin()) AND updated_by = app_actor_id());

GRANT SELECT, INSERT, UPDATE ON app_setting TO arcana_app;

-- ---------------------------------------------------------------------------
-- Audit: append-only record of account and configuration changes
-- ---------------------------------------------------------------------------
-- Any actor can append an event about itself. Only administrators can read.
-- No UPDATE or DELETE grant exists.
CREATE TABLE audit_event (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid        NOT NULL REFERENCES app_user (id),
  action      text        NOT NULL,
  target_type text,
  target_id   text,
  detail      jsonb       NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;

CREATE POLICY audit_event_insert ON audit_event FOR INSERT TO arcana_app
  WITH CHECK (actor_id = app_actor_id());

CREATE POLICY audit_event_select ON audit_event FOR SELECT TO arcana_app
  USING ((SELECT app_actor_is_admin()));

GRANT SELECT, INSERT ON audit_event TO arcana_app;
