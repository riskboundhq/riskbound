-- A password, beside a passkey, for a person of an organisation
-- (docs/adr/0046). Until now a person signed in with a passkey or not at
-- all. A person may now set a password with their link, sign in with
-- their email address and that password, and ask for a new link by email.

-- The password as a salted scrypt hash with its cost in front, never the
-- password. Null for a person who has none.
ALTER TABLE "people" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "password_set_at" timestamp with time zone;--> statement-breakpoint
-- Wrong passwords in a row, and until when sign-in by password is held
-- after too many. A right password sets both back.
ALTER TABLE "people" ADD COLUMN "failed_sign_ins" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint

-- A session opened with a password names no passkey.
ALTER TABLE "person_sessions" ALTER COLUMN "passkey_id" DROP NOT NULL;--> statement-breakpoint

-- The people who use an address, in any organisation, with what is needed
-- to check a password. It runs before the tenant is known. An address may
-- be in more than one organisation, so it returns a few rows, oldest
-- first. No row for a removed person.
CREATE OR REPLACE FUNCTION riskbound_find_people_by_email(p_email text)
  RETURNS TABLE (id uuid, tenant_id uuid, email text, name text, role text,
                 password_hash text, failed_sign_ins integer,
                 locked_until timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT p.id, p.tenant_id, p.email, p.name, p.role, p.password_hash,
           p.failed_sign_ins, p.locked_until
    FROM people p
    WHERE lower(p.email) = lower(p_email) AND p.removed_at IS NULL
    ORDER BY p.created_at, p.id
    LIMIT 5
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_find_people_by_email(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_find_people_by_email(text) TO riskbound_app;
