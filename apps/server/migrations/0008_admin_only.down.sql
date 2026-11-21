CREATE OR REPLACE FUNCTION app_user_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at THEN RAISE EXCEPTION 'account id and creation time cannot change' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF current_user = 'arcana_app' THEN
    IF NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at OR NEW.email_verification_pending <> OLD.email_verification_pending THEN RAISE EXCEPTION 'account metadata cannot be changed directly' USING ERRCODE = 'insufficient_privilege'; END IF;
    IF NOT public.app_actor_is_admin() AND (NEW.username <> OLD.username OR NEW.role <> OLD.role OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at) THEN RAISE EXCEPTION 'only an administrator can change an account''s name, role or status' USING ERRCODE = 'insufficient_privilege'; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP FUNCTION account_owns_data(uuid);
