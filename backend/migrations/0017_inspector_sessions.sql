CREATE TABLE webhook_inspector_sessions (
    issuer text NOT NULL,
    subject uuid NOT NULL,
    session_id uuid NOT NULL,
    verified_github_email boolean NOT NULL,
    revoked_at timestamptz,
    PRIMARY KEY (issuer, subject, session_id)
);

CREATE TABLE webhook_inspector_session_epoch (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    epoch bigint NOT NULL DEFAULT 0 CHECK (epoch >= 0)
);
INSERT INTO webhook_inspector_session_epoch DEFAULT VALUES;

CREATE TABLE webhook_inspector_session_cutoffs (
    issuer text NOT NULL,
    subject uuid NOT NULL,
    minimum_epoch bigint NOT NULL,
    PRIMARY KEY (issuer, subject)
);

ALTER TABLE webhook_audit_log ALTER COLUMN organization_id DROP NOT NULL;
ALTER TABLE webhook_audit_log ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE webhook_audit_log ADD COLUMN previous_resource_id uuid;
ALTER TABLE webhook_audit_log ADD CONSTRAINT webhook_audit_actor_scope_check CHECK (
    CASE WHEN action = 'installation_owner_recovered' THEN
        organization_id IS NULL AND actor_id IS NULL
        AND actor_issuer LIKE 'postgres-role:%' AND previous_resource_id IS NOT NULL
    ELSE
        organization_id IS NOT NULL AND actor_id IS NOT NULL AND previous_resource_id IS NULL
    END
);

CREATE FUNCTION webhook_inspector_registration_epoch()
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS $$
    SELECT epoch FROM webhook_inspector_session_epoch WHERE singleton
$$;

CREATE FUNCTION webhook_inspector_session_active(actor_issuer text, actor_id uuid, current_session uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
    SELECT EXISTS (
        SELECT 1 FROM webhook_inspector_sessions AS registry
        WHERE registry.issuer = actor_issuer AND registry.subject = actor_id
          AND registry.session_id = current_session AND registry.revoked_at IS NULL
    )
$$;

CREATE FUNCTION webhook_register_inspector_session(
    actor_issuer text, actor_id uuid, current_session uuid, registration_epoch bigint, verified_email boolean
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    -- The same identity lock orders registration against owner recovery.
    PERFORM pg_advisory_xact_lock(hashtext(actor_issuer), hashtext(actor_id::text));
    IF registration_epoch IS NULL OR registration_epoch < 0
       OR registration_epoch > webhook_inspector_registration_epoch()
       OR EXISTS (
           SELECT 1 FROM webhook_inspector_session_cutoffs AS cutoff
           WHERE cutoff.issuer = actor_issuer AND cutoff.subject = actor_id
             AND cutoff.minimum_epoch > registration_epoch
       ) THEN
        RETURN false;
    END IF;

    INSERT INTO webhook_inspector_sessions (issuer, subject, session_id, verified_github_email)
    VALUES (actor_issuer, actor_id, current_session, verified_email)
    ON CONFLICT (issuer, subject, session_id) DO NOTHING;
    RETURN webhook_inspector_session_active(actor_issuer, actor_id, current_session);
END
$$;

CREATE FUNCTION webhook_revoke_inspector_session(actor_issuer text, actor_id uuid, current_session uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
    UPDATE webhook_inspector_sessions AS registry SET revoked_at = clock_timestamp()
    WHERE registry.issuer = actor_issuer AND registry.subject = actor_id
      AND registry.session_id = current_session AND registry.revoked_at IS NULL
$$;

CREATE FUNCTION webhook_recover_installation_owner(
    owner_issuer text, incumbent uuid, replacement uuid
)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    recovery_epoch bigint;
BEGIN
    IF owner_issuer IS NULL OR incumbent IS NULL OR replacement IS NULL OR incumbent = replacement THEN
        RETURN 'invalid';
    END IF;

    LOCK TABLE webhook_installation_owners IN SHARE ROW EXCLUSIVE MODE;
    IF NOT EXISTS (
        SELECT 1 FROM webhook_installation_owners
        WHERE issuer = owner_issuer AND subject = incumbent
    ) THEN
        RETURN 'missing_owner';
    END IF;
    IF EXISTS (
        SELECT 1 FROM webhook_installation_owners
        WHERE issuer = owner_issuer AND subject = replacement
    ) THEN
        RETURN 'replacement_already_owner';
    END IF;
    PERFORM 1 FROM webhook_inspector_sessions AS registry
    WHERE registry.issuer = owner_issuer AND registry.subject = replacement
      AND registry.verified_github_email AND registry.revoked_at IS NULL
    LIMIT 1 FOR SHARE;
    IF NOT FOUND THEN
        RETURN 'replacement_not_verified';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(owner_issuer), hashtext(incumbent::text));
    UPDATE webhook_inspector_session_epoch SET epoch = epoch + 1
    WHERE singleton RETURNING epoch INTO recovery_epoch;
    INSERT INTO webhook_inspector_session_cutoffs (issuer, subject, minimum_epoch)
    VALUES (owner_issuer, incumbent, recovery_epoch)
    ON CONFLICT (issuer, subject) DO UPDATE SET minimum_epoch = EXCLUDED.minimum_epoch;
    UPDATE webhook_inspector_sessions SET revoked_at = clock_timestamp()
    WHERE issuer = owner_issuer AND subject = incumbent AND revoked_at IS NULL;

    DELETE FROM webhook_installation_owners WHERE issuer = owner_issuer AND subject = incumbent;
    INSERT INTO webhook_installation_owners (issuer, subject) VALUES (owner_issuer, replacement);

    INSERT INTO webhook_audit_log (actor_issuer, action, resource_id, previous_resource_id)
    VALUES ('postgres-role:' || current_user, 'installation_owner_recovered', replacement, incumbent);
    RETURN 'recovered';
END
$$;

DO $$
DECLARE
    migration_schema name := current_schema();
    signature text;
BEGIN
    FOREACH signature IN ARRAY ARRAY[
        'webhook_inspector_registration_epoch()',
        'webhook_inspector_session_active(text, uuid, uuid)',
        'webhook_register_inspector_session(text, uuid, uuid, bigint, boolean)',
        'webhook_revoke_inspector_session(text, uuid, uuid)',
        'webhook_recover_installation_owner(text, uuid, uuid)'
    ] LOOP
        EXECUTE format('ALTER FUNCTION %I.%s SET search_path TO pg_catalog, %I, pg_temp',
                       migration_schema, signature, migration_schema);
        EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC', migration_schema, signature);
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app')
           AND signature NOT LIKE 'webhook_recover_installation_owner(%' THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO webhook_app', migration_schema, signature);
        END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        REVOKE ALL ON webhook_inspector_sessions, webhook_inspector_session_epoch,
                      webhook_inspector_session_cutoffs FROM webhook_app;
    END IF;
END
$$;
