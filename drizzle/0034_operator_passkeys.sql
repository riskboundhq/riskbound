-- Sign-in to the operator's console with passkeys (docs/adr/0036). Until
-- now the person who runs a hosted Riskbound typed the operator key into
-- the console. Now the console signs a person in with a passkey, and the
-- operator key stays on the server that runs the console.
--
-- Like the waitlist and the invites, none of this is tenant data. It lives
-- in the site schema, which riskbound_app cannot touch, and the API reaches
-- it only through the functions below, only for a caller holding the
-- operator key.
CREATE TABLE IF NOT EXISTS site.operator_passkeys (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "email" text NOT NULL,
  -- The passkey's own id, as the browser gives it (base64url).
  "credential_id" text NOT NULL UNIQUE,
  -- The public half of the passkey (COSE, base64url). The private half
  -- never leaves the person's device, so nothing here can sign in.
  "public_key" text NOT NULL,
  "counter" bigint NOT NULL DEFAULT 0,
  -- How the browser can reach the passkey, as a JSON list. A hint only.
  "transports" text,
  "label" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "last_used_at" timestamp with time zone
);--> statement-breakpoint

-- Short-lived values, each stored as the SHA-256 of the value and never as
-- the value itself:
--   link     a one-time link that lets its holder add a passkey for an address
--   once     a sign-in or registration challenge that has been used, kept so
--            that it cannot be used a second time
--   session  a signed-in browser
CREATE TABLE IF NOT EXISTS site.operator_tokens (
  "token_hash" text PRIMARY KEY,
  "kind" text NOT NULL CHECK ("kind" IN ('link', 'once', 'session')),
  "email" text,
  "passkey_id" uuid REFERENCES site.operator_passkeys("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS operator_tokens_expires_idx ON site.operator_tokens ("expires_at");--> statement-breakpoint

-- Stores a link for an address. Also clears out what ran out over a day ago.
CREATE OR REPLACE FUNCTION riskbound_operator_link_create(p_token_hash text, p_email text,
                                                          p_expires_at timestamp with time zone)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    DELETE FROM site.operator_tokens WHERE expires_at < now() - interval '1 day';
    INSERT INTO site.operator_tokens (token_hash, kind, email, expires_at)
    VALUES (p_token_hash, 'link', lower(p_email), p_expires_at);
  $$;--> statement-breakpoint

-- What a link stands for. No row for an unknown link.
CREATE OR REPLACE FUNCTION riskbound_operator_link_state(p_token_hash text)
  RETURNS TABLE (email text, expires_at timestamp with time zone, used_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    SELECT email, expires_at, used_at FROM site.operator_tokens
    WHERE token_hash = p_token_hash AND kind = 'link'
  $$;--> statement-breakpoint

-- Adds a passkey. The challenge must not have been used before. With a
-- link, the link is used up and the passkey is for the link's address;
-- without one, it is for p_email (the caller has checked a session).
-- status is one of: ok, once_used, exists, link_gone.
CREATE OR REPLACE FUNCTION riskbound_operator_passkey_add(
    p_email text, p_credential_id text, p_public_key text, p_counter bigint,
    p_transports text, p_label text, p_once_hash text,
    p_once_expires_at timestamp with time zone, p_link_hash text)
  RETURNS TABLE (status text, id uuid, email text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
DECLARE
  v_email text := lower(p_email);
  v_id uuid;
BEGIN
  INSERT INTO site.operator_tokens (token_hash, kind, expires_at, used_at)
  VALUES (p_once_hash, 'once', p_once_expires_at, now())
  ON CONFLICT (token_hash) DO NOTHING;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'once_used'::text, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM site.operator_passkeys k WHERE k.credential_id = p_credential_id) THEN
    RETURN QUERY SELECT 'exists'::text, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  IF p_link_hash IS NOT NULL THEN
    UPDATE site.operator_tokens t SET used_at = now()
    WHERE t.token_hash = p_link_hash AND t.kind = 'link'
      AND t.used_at IS NULL AND t.expires_at > now()
    RETURNING t.email INTO v_email;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'link_gone'::text, NULL::uuid, NULL::text;
      RETURN;
    END IF;
  END IF;

  IF v_email IS NULL THEN
    RAISE EXCEPTION 'a passkey needs an address';
  END IF;

  INSERT INTO site.operator_passkeys (email, credential_id, public_key, counter, transports, label)
  VALUES (v_email, p_credential_id, p_public_key, p_counter, p_transports, p_label)
  RETURNING operator_passkeys.id INTO v_id;
  RETURN QUERY SELECT 'ok'::text, v_id, v_email;
END;
$$;--> statement-breakpoint

-- Every passkey, oldest first, with its own id so that a device can be told
-- it already holds one. Never the public key: a list has no use for it.
CREATE OR REPLACE FUNCTION riskbound_operator_passkeys()
  RETURNS TABLE (id uuid, email text, label text, credential_id text,
                 created_at timestamp with time zone, last_used_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    SELECT id, email, label, credential_id, created_at, last_used_at
    FROM site.operator_passkeys ORDER BY created_at
  $$;--> statement-breakpoint

-- One passkey by the id the browser names at sign-in, with what is needed
-- to check its signature.
CREATE OR REPLACE FUNCTION riskbound_operator_passkey_find(p_credential_id text)
  RETURNS TABLE (id uuid, email text, public_key text, counter bigint, transports text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    SELECT id, email, public_key, counter, transports FROM site.operator_passkeys
    WHERE credential_id = p_credential_id
  $$;--> statement-breakpoint

-- Removes a passkey. Its sessions go with it. False for an unknown id.
CREATE OR REPLACE FUNCTION riskbound_operator_passkey_remove(p_id uuid)
  RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    WITH gone AS (DELETE FROM site.operator_passkeys WHERE id = p_id RETURNING 1)
    SELECT EXISTS (SELECT 1 FROM gone)
  $$;--> statement-breakpoint

-- Starts a session for a passkey. With a challenge (a sign-in), the
-- challenge must not have been used before. Without one, the caller has
-- just added the passkey. status is one of: ok, once_used, no_passkey.
CREATE OR REPLACE FUNCTION riskbound_operator_session_create(
    p_token_hash text, p_passkey_id uuid, p_counter bigint,
    p_expires_at timestamp with time zone, p_once_hash text,
    p_once_expires_at timestamp with time zone)
  RETURNS TABLE (status text, email text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
DECLARE
  v_email text;
BEGIN
  DELETE FROM site.operator_tokens t WHERE t.expires_at < now() - interval '1 day';

  IF p_once_hash IS NOT NULL THEN
    INSERT INTO site.operator_tokens (token_hash, kind, expires_at, used_at)
    VALUES (p_once_hash, 'once', p_once_expires_at, now())
    ON CONFLICT (token_hash) DO NOTHING;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'once_used'::text, NULL::text;
      RETURN;
    END IF;
  END IF;

  UPDATE site.operator_passkeys k
  SET counter = COALESCE(p_counter, k.counter), last_used_at = now()
  WHERE k.id = p_passkey_id
  RETURNING k.email INTO v_email;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_passkey'::text, NULL::text;
    RETURN;
  END IF;

  INSERT INTO site.operator_tokens (token_hash, kind, email, passkey_id, expires_at)
  VALUES (p_token_hash, 'session', v_email, p_passkey_id, p_expires_at);
  RETURN QUERY SELECT 'ok'::text, v_email;
END;
$$;--> statement-breakpoint

-- Who a session is, while it lasts. No row once it has run out or ended.
CREATE OR REPLACE FUNCTION riskbound_operator_session_state(p_token_hash text)
  RETURNS TABLE (email text, passkey_id uuid, expires_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    SELECT email, passkey_id, expires_at FROM site.operator_tokens
    WHERE token_hash = p_token_hash AND kind = 'session' AND expires_at > now()
  $$;--> statement-breakpoint

-- Ends a session.
CREATE OR REPLACE FUNCTION riskbound_operator_session_end(p_token_hash text)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    DELETE FROM site.operator_tokens WHERE token_hash = p_token_hash AND kind = 'session'
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION
  riskbound_operator_link_create(text, text, timestamp with time zone),
  riskbound_operator_link_state(text),
  riskbound_operator_passkey_add(text, text, text, bigint, text, text, text, timestamp with time zone, text),
  riskbound_operator_passkeys(),
  riskbound_operator_passkey_find(text),
  riskbound_operator_passkey_remove(uuid),
  riskbound_operator_session_create(text, uuid, bigint, timestamp with time zone, text, timestamp with time zone),
  riskbound_operator_session_state(text),
  riskbound_operator_session_end(text)
  FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  riskbound_operator_link_create(text, text, timestamp with time zone),
  riskbound_operator_link_state(text),
  riskbound_operator_passkey_add(text, text, text, bigint, text, text, text, timestamp with time zone, text),
  riskbound_operator_passkeys(),
  riskbound_operator_passkey_find(text),
  riskbound_operator_passkey_remove(uuid),
  riskbound_operator_session_create(text, uuid, bigint, timestamp with time zone, text, timestamp with time zone),
  riskbound_operator_session_end(text),
  riskbound_operator_session_state(text)
  TO riskbound_app;
