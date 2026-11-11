-- Reverses 0001_identity.up.sql. Dropping a table drops its policies, triggers
-- and grants with it.
DROP TABLE audit_event;
DROP TABLE app_setting;
DROP TABLE session;
DROP TABLE app_user;
DROP FUNCTION auth_login_lookup(text);
DROP FUNCTION app_actor_is_admin();
DROP FUNCTION app_user_guard();
DROP FUNCTION app_actor_id();
DROP FUNCTION app_session_is_trusted();

REVOKE SELECT ON schema_migration FROM arcana_app;
REVOKE USAGE ON SCHEMA public FROM arcana_app;

-- The arcana_app role itself is left in place. Roles are cluster-wide and
-- another Arcana database on the same server may depend on it. To remove it
-- once nothing uses it: DROP ROLE arcana_app;
