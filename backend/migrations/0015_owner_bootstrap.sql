CREATE TABLE webhook_owner_bootstrap (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    issuer text NOT NULL,
    email text COLLATE "C" NOT NULL,
    token_digest bytea NOT NULL CHECK (octet_length(token_digest) = 32),
    expires_at timestamptz NOT NULL
);

CREATE FUNCTION webhook_issue_owner_bootstrap(actor_issuer text, verified_email text)
RETURNS TABLE (status text, invitation_token text) LANGUAGE plpgsql AS $$
DECLARE
    recipient text := translate(btrim(verified_email), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
    token text;
BEGIN
    IF actor_issuer IS NULL OR actor_issuer NOT LIKE '%/auth/v1'
       OR recipient IS NULL OR octet_length(recipient) > 254
       OR recipient !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+$' THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::text;
        RETURN;
    END IF;

    -- Serialize issue, consume and manual owner inserts across the installation.
    LOCK TABLE webhook_installation_owners IN SHARE ROW EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM webhook_installation_owners) THEN
        RETURN QUERY SELECT 'unavailable'::text, NULL::text;
        RETURN;
    END IF;

    token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    INSERT INTO webhook_owner_bootstrap (issuer, email, token_digest, expires_at)
    VALUES (actor_issuer, recipient, sha256(convert_to(token, 'UTF8')), clock_timestamp() + interval '48 hours')
    ON CONFLICT (singleton) DO UPDATE
    SET issuer = EXCLUDED.issuer, email = EXCLUDED.email, token_digest = EXCLUDED.token_digest,
        expires_at = EXCLUDED.expires_at;
    RETURN QUERY SELECT 'created'::text, token;
END
$$;

CREATE FUNCTION webhook_accept_owner_bootstrap(
    actor_issuer text, actor_subject uuid, actor_email text, invite_token text
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    digest bytea := sha256(convert_to(invite_token, 'UTF8'));
BEGIN
    -- Unrelated invitations never need to acquire the installation lock.
    IF NOT EXISTS (
        SELECT 1 FROM webhook_owner_bootstrap AS invite
        WHERE invite.issuer = actor_issuer AND invite.email = actor_email COLLATE "C"
          AND invite.token_digest = digest AND invite.expires_at > clock_timestamp()
    ) THEN
        RETURN false;
    END IF;

    LOCK TABLE webhook_installation_owners IN SHARE ROW EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM webhook_installation_owners) THEN
        RETURN false;
    END IF;

    DELETE FROM webhook_owner_bootstrap AS invite
    WHERE invite.issuer = actor_issuer AND invite.email = actor_email COLLATE "C"
      AND invite.token_digest = digest AND invite.expires_at > clock_timestamp();
    IF NOT FOUND THEN RETURN false; END IF;

    INSERT INTO webhook_installation_owners (issuer, subject) VALUES (actor_issuer, actor_subject);
    RETURN true;
END
$$;

DO $$
DECLARE
    migration_schema name := current_schema();
BEGIN
    EXECUTE format('ALTER FUNCTION %I.webhook_issue_owner_bootstrap(text, text)
                    SET search_path TO pg_catalog, %I, pg_temp', migration_schema, migration_schema);
    EXECUTE format('ALTER FUNCTION %I.webhook_accept_owner_bootstrap(text, uuid, text, text)
                    SET search_path TO pg_catalog, %I, pg_temp', migration_schema, migration_schema);
    REVOKE ALL ON FUNCTION webhook_issue_owner_bootstrap(text, text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION webhook_accept_owner_bootstrap(text, uuid, text, text) FROM PUBLIC;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        REVOKE ALL ON webhook_owner_bootstrap FROM webhook_app;
        GRANT EXECUTE ON FUNCTION webhook_accept_owner_bootstrap(text, uuid, text, text) TO webhook_app;
    END IF;
END
$$;
