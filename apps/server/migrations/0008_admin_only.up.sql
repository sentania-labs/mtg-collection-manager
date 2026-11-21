-- Count owner data without giving administrators access to another account's rows.
-- Briefly lift FORCE for this migration's backfill; all tables are locked by
-- ALTER TABLE until the transaction commits and FORCE is restored below.
ALTER TABLE app_user ADD COLUMN owned_data_count bigint NOT NULL DEFAULT 0 CHECK (owned_data_count >= 0);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['location','inventory_lot','physical_copy','import_batch','import_row','inventory_ledger','deck','deck_entry','deck_revision','deck_revision_entry'] LOOP
    EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('UPDATE app_user u SET owned_data_count = owned_data_count + x.n FROM (SELECT owner_id, count(*) AS n FROM %I GROUP BY owner_id) x WHERE x.owner_id = u.id', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
CREATE FUNCTION account_owned_data_counter() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE is_admin boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.app_user SET owned_data_count = owned_data_count + 1 WHERE id = NEW.owner_id RETURNING role = 'admin' INTO is_admin;
    IF is_admin THEN RAISE EXCEPTION 'Administrator accounts cannot own collection data. Use a separate user account.' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  UPDATE public.app_user SET owned_data_count = owned_data_count - 1 WHERE id = OLD.owner_id;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION account_owned_data_counter() FROM PUBLIC;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['location','inventory_lot','physical_copy','import_batch','import_row','inventory_ledger','deck','deck_entry','deck_revision','deck_revision_entry'] LOOP
    EXECUTE format('CREATE TRIGGER account_owned_data_count AFTER INSERT OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION account_owned_data_counter()', t);
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION app_user_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'account id and creation time cannot change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'arcana_app' THEN
    IF NEW.owned_data_count <> OLD.owned_data_count OR NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at OR NEW.email_verification_pending <> OLD.email_verification_pending THEN
      RAISE EXCEPTION 'account metadata cannot be changed directly' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT public.app_actor_is_admin() AND (NEW.username <> OLD.username OR NEW.role <> OLD.role OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at) THEN
      RAISE EXCEPTION 'only an administrator can change an account''s name, role or status' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.role = 'admin' AND OLD.role <> 'admin' AND OLD.owned_data_count > 0 THEN
      RAISE EXCEPTION 'This account owns collection data. Use a separate administrator account.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
