-- Every password change revokes all outstanding reset links in the same transaction.
CREATE FUNCTION revoke_reset_tokens_on_password_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.password_hash IS DISTINCT FROM OLD.password_hash THEN
    DELETE FROM public.auth_action_token WHERE user_id = NEW.id AND purpose = 'reset';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION revoke_reset_tokens_on_password_change() FROM PUBLIC;
CREATE TRIGGER revoke_reset_tokens AFTER UPDATE OF password_hash ON app_user
  FOR EACH ROW EXECUTE FUNCTION revoke_reset_tokens_on_password_change();

-- Lock the user before deleting the token, the same order used by password
-- changes and token issuance. This avoids a password-change/reset deadlock.
CREATE OR REPLACE FUNCTION auth_consume_token(p_token bytea, p_purpose text, p_password_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid;
BEGIN
  IF NOT public.app_session_is_trusted() OR p_purpose NOT IN ('verify', 'reset') THEN RETURN NULL; END IF;
  SELECT user_id INTO uid FROM public.auth_action_token
    WHERE token_hash = p_token AND purpose = p_purpose AND expires_at > now();
  IF uid IS NULL THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.app_user WHERE id = uid AND disabled_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  DELETE FROM public.auth_action_token
    WHERE token_hash = p_token AND purpose = p_purpose AND user_id = uid AND expires_at > now();
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_purpose = 'verify' THEN
    UPDATE public.app_user SET email_verified_at = now(), email_verification_pending = false, updated_at = now() WHERE id = uid;
  ELSE
    UPDATE public.app_user SET password_hash = p_password_hash, sessions_valid_after = clock_timestamp(), updated_at = now(),
      email_verified_at = COALESCE(email_verified_at, now()), email_verification_pending = false WHERE id = uid;
    -- Also revoke when the replacement hash happens to equal the current hash.
    DELETE FROM public.auth_action_token WHERE user_id = uid AND purpose = 'reset';
  END IF;
  RETURN uid;
END $$;
