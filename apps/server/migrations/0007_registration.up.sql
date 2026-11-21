-- Existing accounts were created by an administrator and remain able to sign in.
ALTER TABLE app_user ADD COLUMN email_verified_at timestamptz;
ALTER TABLE app_user ADD COLUMN email_verification_pending boolean NOT NULL DEFAULT false;

-- Private to SECURITY DEFINER functions: raw tokens never enter the database.
CREATE TABLE auth_action_token (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user(id),
  purpose text NOT NULL CHECK (purpose IN ('verify', 'reset')),
  expires_at timestamptz NOT NULL
);
CREATE INDEX auth_action_token_user ON auth_action_token(user_id, purpose);
CREATE INDEX auth_action_token_expiry ON auth_action_token(expires_at);

CREATE FUNCTION auth_register(p_username text, p_hash text, p_token bytea, p_verify boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid;
BEGIN
  IF NOT public.app_session_is_trusted() THEN RETURN NULL; END IF;
  IF COALESCE((SELECT value::boolean FROM public.app_setting WHERE key = 'registration.enabled'), true) = false THEN
    RETURN NULL;
  END IF;
  DELETE FROM public.auth_action_token WHERE expires_at <= now();
  INSERT INTO public.app_user(username, role, password_hash, email_verification_pending)
  VALUES (p_username, 'user', p_hash, p_verify)
  ON CONFLICT (username) DO NOTHING RETURNING id INTO uid;
  IF uid IS NOT NULL AND p_verify THEN
    INSERT INTO public.auth_action_token VALUES (p_token, uid, 'verify', now() + interval '24 hours');
  END IF;
  RETURN uid;
END $$;

CREATE FUNCTION auth_issue_token(p_username text, p_purpose text, p_token bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid;
BEGIN
  IF NOT public.app_session_is_trusted() OR p_purpose NOT IN ('verify', 'reset') THEN RETURN false; END IF;
  DELETE FROM public.auth_action_token WHERE expires_at <= now();
  SELECT id INTO uid FROM public.app_user WHERE username = p_username AND disabled_at IS NULL
    AND (p_purpose <> 'verify' OR email_verified_at IS NULL) FOR UPDATE;
  IF uid IS NULL THEN RETURN false; END IF;
  DELETE FROM public.auth_action_token WHERE user_id = uid AND purpose = p_purpose;
  INSERT INTO public.auth_action_token VALUES (p_token, uid, p_purpose, now() + interval '1 hour');
  RETURN true;
END $$;

CREATE FUNCTION auth_consume_token(p_token bytea, p_purpose text, p_password_hash text)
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
      email_verified_at = COALESCE(email_verified_at, now()), email_verification_pending = false
      WHERE id = uid AND disabled_at IS NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    DELETE FROM public.auth_action_token WHERE user_id = uid AND purpose = 'reset';
    RETURN uid;
  END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN uid;
END $$;
CREATE FUNCTION admin_mark_email_verified(p_user uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.app_actor_is_admin() THEN RETURN false; END IF;
  UPDATE public.app_user SET email_verified_at = now(), email_verification_pending = false, updated_at = now()
    WHERE id = p_user AND email_verified_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.auth_action_token WHERE user_id = p_user AND purpose = 'verify';
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION admin_mark_email_verified(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_mark_email_verified(uuid) TO arcana_app;
REVOKE ALL ON FUNCTION auth_register(text,text,bytea,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_issue_token(text,text,bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_consume_token(bytea,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_register(text,text,bytea,boolean), auth_issue_token(text,text,bytea), auth_consume_token(bytea,text,text) TO arcana_app;
