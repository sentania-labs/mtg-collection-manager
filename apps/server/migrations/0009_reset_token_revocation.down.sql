DROP TRIGGER revoke_reset_tokens ON app_user;
DROP FUNCTION revoke_reset_tokens_on_password_change();
CREATE OR REPLACE FUNCTION auth_consume_token(p_token bytea, p_purpose text, p_password_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid;
BEGIN
  IF NOT public.app_session_is_trusted() OR p_purpose NOT IN ('verify', 'reset') THEN RETURN NULL; END IF;
  DELETE FROM public.auth_action_token WHERE token_hash = p_token AND purpose = p_purpose AND expires_at > now()
  RETURNING user_id INTO uid;
  IF uid IS NULL THEN RETURN NULL; END IF;
  IF p_purpose = 'verify' THEN
    UPDATE public.app_user SET email_verified_at = now(), email_verification_pending = false, updated_at = now() WHERE id = uid AND disabled_at IS NULL;
  ELSE
    UPDATE public.app_user SET password_hash = p_password_hash, sessions_valid_after = clock_timestamp(), updated_at = now(),
      email_verified_at = COALESCE(email_verified_at, now()), email_verification_pending = false WHERE id = uid AND disabled_at IS NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    DELETE FROM public.auth_action_token WHERE user_id = uid AND purpose = 'reset';
    RETURN uid;
  END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN uid;
END $$;
