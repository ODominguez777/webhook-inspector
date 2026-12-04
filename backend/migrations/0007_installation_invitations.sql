CREATE TABLE webhook_installation_owners (
    issuer text NOT NULL,
    subject uuid NOT NULL,
    PRIMARY KEY (issuer, subject)
);

CREATE TABLE webhook_organization_invitations (
    organization_id uuid PRIMARY KEY REFERENCES webhook_organizations (id),
    issuer text NOT NULL,
    email text COLLATE "C" NOT NULL CHECK (octet_length(email) BETWEEN 3 AND 254),
    token_digest bytea UNIQUE NOT NULL CHECK (octet_length(token_digest) = 32),
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '48 hours'),
    revoked_at timestamptz,
    accepted_by uuid,
    accepted_at timestamptz,
    CHECK ((accepted_by IS NULL) = (accepted_at IS NULL))
);

CREATE FUNCTION webhook_create_organization_invitation(
    actor_issuer text, actor_subject uuid, organization_name text, invite_email text
)
RETURNS TABLE (status text, organization_id uuid, invitation_token text)
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    created_id uuid;
    invite_token text;
BEGIN
    PERFORM 1 FROM webhook_installation_owners AS owner
    WHERE owner.issuer = actor_issuer AND owner.subject = actor_subject
    FOR KEY SHARE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    INSERT INTO webhook_organizations (name) VALUES (organization_name)
    ON CONFLICT (name) DO NOTHING
    RETURNING id INTO created_id;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'organization_exists'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    invite_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    INSERT INTO webhook_organization_invitations (
        organization_id, issuer, email, token_digest, created_by
    ) VALUES (
        created_id, actor_issuer, invite_email, sha256(convert_to(invite_token, 'UTF8')),
        actor_subject
    );

    RETURN QUERY SELECT 'created'::text, created_id, invite_token;
END
$$;

CREATE FUNCTION webhook_accept_organization_invitation(
    actor_issuer text, actor_subject uuid, actor_email text, invite_token text
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    accepted_organization uuid;
BEGIN
    UPDATE webhook_organization_invitations AS invitation
    SET accepted_by = actor_subject, accepted_at = clock_timestamp()
    WHERE invitation.token_digest = sha256(convert_to(invite_token, 'UTF8'))
      AND invitation.issuer = actor_issuer AND invitation.email = actor_email COLLATE "C"
      AND invitation.accepted_at IS NULL AND invitation.revoked_at IS NULL
      AND invitation.expires_at > clock_timestamp()
    RETURNING invitation.organization_id INTO accepted_organization;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    INSERT INTO webhook_organization_memberships (issuer, subject, organization_id, role)
    VALUES (actor_issuer, actor_subject, accepted_organization, 'administrator')
    ON CONFLICT (issuer, subject, organization_id)
    DO UPDATE SET role = EXCLUDED.role;
    RETURN true;
END
$$;

REVOKE ALL ON FUNCTION webhook_create_organization_invitation(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION webhook_accept_organization_invitation(text, uuid, text, text) FROM PUBLIC;

DO $$
DECLARE
    migration_schema name := current_schema();
BEGIN
    EXECUTE format(
        'ALTER FUNCTION %I.webhook_create_organization_invitation(text, uuid, text, text)
         SET search_path TO pg_catalog, %I, pg_temp',
        migration_schema, migration_schema
    );
    EXECUTE format(
        'ALTER FUNCTION %I.webhook_accept_organization_invitation(text, uuid, text, text)
         SET search_path TO pg_catalog, %I, pg_temp',
        migration_schema, migration_schema
    );

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        REVOKE ALL ON webhook_installation_owners, webhook_organization_invitations FROM webhook_app;
        GRANT SELECT ON webhook_installation_owners TO webhook_app;
        GRANT EXECUTE ON FUNCTION webhook_create_organization_invitation(text, uuid, text, text)
            TO webhook_app;
        GRANT EXECUTE ON FUNCTION webhook_accept_organization_invitation(text, uuid, text, text)
            TO webhook_app;
    END IF;
END
$$;
