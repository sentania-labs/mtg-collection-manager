DROP FUNCTION admin_mark_email_verified(uuid);
DROP FUNCTION auth_consume_token(bytea,text,text);
DROP FUNCTION auth_issue_token(text,text,bytea);
DROP FUNCTION auth_register(text,text,bytea,boolean);
DROP TABLE auth_action_token;
ALTER TABLE app_user DROP COLUMN email_verification_pending, DROP COLUMN email_verified_at;

CREATE OR REPLACE FUNCTION app_user_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'account id and creation time cannot change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'arcana_app' AND NOT public.app_actor_is_admin() THEN
    IF NEW.username <> OLD.username OR NEW.role <> OLD.role OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at THEN
      RAISE EXCEPTION 'only an administrator can change an account''s name, role or status' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
