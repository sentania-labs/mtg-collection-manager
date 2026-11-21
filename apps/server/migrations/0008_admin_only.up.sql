-- Whether an account owns collection data, decided only when it is promoted.
-- The function runs as the caller, so row-level security still applies: it
-- looks through the target account's own policy view and returns one boolean,
-- never a row. Only an administrator may ask.
CREATE FUNCTION account_owns_data(p_user uuid) RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE prior text; owns boolean;
BEGIN
  IF NOT public.app_actor_is_admin() THEN
    RAISE EXCEPTION 'only an administrator can ask this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  prior := pg_catalog.current_setting('app.user_id', true);
  PERFORM pg_catalog.set_config('app.user_id', p_user::pg_catalog.text, true);
  owns := EXISTS (SELECT 1 FROM public.location) OR EXISTS (SELECT 1 FROM public.inventory_lot) OR EXISTS (SELECT 1 FROM public.physical_copy) OR EXISTS (SELECT 1 FROM public.import_batch) OR EXISTS (SELECT 1 FROM public.import_row) OR EXISTS (SELECT 1 FROM public.inventory_ledger) OR EXISTS (SELECT 1 FROM public.deck) OR EXISTS (SELECT 1 FROM public.deck_entry) OR EXISTS (SELECT 1 FROM public.deck_revision) OR EXISTS (SELECT 1 FROM public.deck_revision_entry);
  PERFORM pg_catalog.set_config('app.user_id', COALESCE(prior, ''), true);
  RETURN owns;
END $$;
REVOKE ALL ON FUNCTION account_owns_data(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_owns_data(uuid) TO arcana_app;
CREATE OR REPLACE FUNCTION app_user_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'account id and creation time cannot change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'arcana_app' THEN
    IF NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at OR NEW.email_verification_pending <> OLD.email_verification_pending THEN
      RAISE EXCEPTION 'account metadata cannot be changed directly' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT public.app_actor_is_admin() AND (NEW.username <> OLD.username OR NEW.role <> OLD.role OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at) THEN
      RAISE EXCEPTION 'only an administrator can change an account''s name, role or status' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.role = 'admin' AND OLD.role <> 'admin' AND public.account_owns_data(OLD.id) THEN
      RAISE EXCEPTION 'This account owns collection data. Use a separate administrator account.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
