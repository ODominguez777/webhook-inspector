CREATE TABLE webhook_member_invitations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES webhook_organizations (id),
    issuer text NOT NULL,
    email text COLLATE "C" NOT NULL CHECK (octet_length(email) BETWEEN 3 AND 254),
    role text NOT NULL CHECK (role IN ('administrator', 'maintainer', 'developer')),
    environment_ids uuid[] NOT NULL,
    token_digest bytea UNIQUE NOT NULL CHECK (octet_length(token_digest) = 32),
    created_by uuid NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '48 hours'),
    revoked_at timestamptz,
    accepted_by uuid,
    CHECK (CASE WHEN role = 'administrator' THEN cardinality(environment_ids) = 0
                ELSE cardinality(environment_ids) BETWEEN 1 AND 50 END)
);

CREATE INDEX webhook_member_invitation_organization
    ON webhook_member_invitations (organization_id, issuer, email);

-- Serialize grants and revocations within an organization and re-check the actor after locking.
CREATE FUNCTION webhook_lock_member_administrator(actor_issuer text, actor_id uuid, company uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM webhook_organizations WHERE id = company FOR UPDATE;
    RETURN EXISTS (
        SELECT 1 FROM webhook_organization_memberships AS member
        WHERE member.organization_id = company AND member.issuer = actor_issuer
          AND member.subject = actor_id AND member.role = 'administrator'
    );
END
$$;

CREATE FUNCTION webhook_create_member_invitation(
    actor_issuer text, actor_id uuid, company uuid, invite_email text,
    invite_role text, scopes uuid[]
)
RETURNS TABLE (status text, invitation_token text)
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    token text;
BEGIN
    IF NOT webhook_lock_member_administrator(actor_issuer, actor_id, company) THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::text;
        RETURN;
    END IF;

    IF cardinality(scopes) <> (
        SELECT count(*)
        FROM webhook_environments AS environment
        JOIN webhook_projects AS project ON project.id = environment.project_id
        WHERE project.organization_id = company AND environment.id = ANY(scopes)
    ) THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::text;
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM webhook_member_invitations AS invite
        WHERE invite.organization_id = company AND invite.issuer = actor_issuer
          AND invite.email = invite_email COLLATE "C"
          AND invite.accepted_by IS NULL AND invite.revoked_at IS NULL
          AND invite.expires_at > clock_timestamp()
    ) THEN
        RETURN QUERY SELECT 'conflict'::text, NULL::text;
        RETURN;
    END IF;

    token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    INSERT INTO webhook_member_invitations (
        organization_id, issuer, email, role, environment_ids, token_digest, created_by
    ) VALUES (
        company, actor_issuer, invite_email, invite_role, scopes,
        sha256(convert_to(token, 'UTF8')), actor_id
    );
    RETURN QUERY SELECT 'created'::text, token;
END
$$;

CREATE FUNCTION webhook_accept_member_invitation(
    actor_issuer text, actor_id uuid, actor_email text, invite_token text
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    invite webhook_member_invitations;
BEGIN
    SELECT * INTO invite FROM webhook_member_invitations AS candidate
    WHERE candidate.token_digest = sha256(convert_to(invite_token, 'UTF8'))
      AND candidate.issuer = actor_issuer AND candidate.email = actor_email COLLATE "C";
    IF NOT FOUND THEN RETURN 'missing'; END IF;

    PERFORM 1 FROM webhook_organizations WHERE id = invite.organization_id FOR UPDATE;
    SELECT * INTO STRICT invite FROM webhook_member_invitations WHERE id = invite.id;
    IF invite.revoked_at IS NOT NULL OR invite.expires_at <= clock_timestamp() THEN
        RETURN 'unavailable';
    END IF;
    IF invite.accepted_by IS NOT NULL THEN
        IF invite.accepted_by = actor_id AND EXISTS (
            SELECT 1 FROM webhook_organization_memberships AS member
            WHERE member.issuer = actor_issuer AND member.subject = actor_id
              AND member.organization_id = invite.organization_id AND member.role = invite.role
        ) THEN RETURN 'accepted'; END IF;
        RETURN 'unavailable';
    END IF;

    -- Revalidate the scope before granting access, even if environments change after issuance.
    IF cardinality(invite.environment_ids) <> (
        SELECT count(*)
        FROM webhook_environments AS environment
        JOIN webhook_projects AS project ON project.id = environment.project_id
        WHERE project.organization_id = invite.organization_id
          AND environment.id = ANY(invite.environment_ids)
    ) THEN RETURN 'unavailable'; END IF;

    INSERT INTO webhook_organization_memberships (issuer, subject, organization_id, role)
    VALUES (actor_issuer, actor_id, invite.organization_id, invite.role)
    ON CONFLICT (issuer, subject, organization_id) DO NOTHING;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;

    INSERT INTO webhook_environment_grants (issuer, subject, organization_id, environment_id)
    SELECT actor_issuer, actor_id, invite.organization_id, scope
    FROM unnest(invite.environment_ids) AS scope;

    UPDATE webhook_member_invitations SET accepted_by = actor_id WHERE id = invite.id;
    RETURN 'created';
END
$$;

CREATE FUNCTION webhook_list_organization_members(actor_issuer text, actor_id uuid, company uuid)
RETURNS TABLE (
    id uuid, email text, role text, environment_ids uuid[], expires_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER AS $$
    WITH authorized AS (
        SELECT 1 FROM webhook_organization_memberships AS actor
        WHERE actor.organization_id = company AND actor.issuer = actor_issuer
          AND actor.subject = actor_id AND actor.role = 'administrator'
    )
    SELECT member.subject AS id,
           COALESCE(invite.email, initial.email) AS email,
           member.role,
           ARRAY(
               SELECT scope.environment_id FROM webhook_environment_grants AS scope
               WHERE scope.organization_id = company AND scope.issuer = actor_issuer
                 AND scope.subject = member.subject ORDER BY scope.environment_id
           ) AS environment_ids,
           NULL::timestamptz AS expires_at
    FROM authorized
    CROSS JOIN webhook_organization_memberships AS member
    LEFT JOIN webhook_organization_invitations AS initial
      ON initial.organization_id = company AND initial.issuer = actor_issuer
     AND initial.accepted_by = member.subject
    LEFT JOIN LATERAL (
        SELECT candidate.email FROM webhook_member_invitations AS candidate
        WHERE candidate.organization_id = company AND candidate.issuer = actor_issuer
          AND candidate.accepted_by = member.subject AND candidate.revoked_at IS NULL
        ORDER BY candidate.expires_at DESC LIMIT 1
    ) AS invite ON true
    WHERE member.organization_id = company AND member.issuer = actor_issuer
    UNION ALL
    SELECT invite.id, invite.email, invite.role, invite.environment_ids, invite.expires_at
    FROM authorized CROSS JOIN webhook_member_invitations AS invite
    WHERE invite.organization_id = company AND invite.issuer = actor_issuer
      AND invite.accepted_by IS NULL AND invite.revoked_at IS NULL
      AND invite.expires_at > statement_timestamp()
    ORDER BY expires_at NULLS FIRST, email NULLS LAST, id
$$;

CREATE FUNCTION webhook_revoke_member_access(
    actor_issuer text, actor_id uuid, company uuid, target uuid, pending_invitation boolean
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    IF NOT webhook_lock_member_administrator(actor_issuer, actor_id, company) THEN
        RETURN 'forbidden';
    END IF;
    IF pending_invitation THEN
        UPDATE webhook_member_invitations SET revoked_at = clock_timestamp()
        WHERE id = target AND organization_id = company AND issuer = actor_issuer
          AND accepted_by IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp();
        IF NOT FOUND THEN RETURN 'unavailable'; END IF;
    ELSE
        IF target = actor_id THEN RETURN 'forbidden'; END IF;
        DELETE FROM webhook_organization_memberships
        WHERE organization_id = company AND issuer = actor_issuer AND subject = target;
        IF NOT FOUND THEN RETURN 'unavailable'; END IF;

        UPDATE webhook_member_invitations SET revoked_at = clock_timestamp()
        WHERE organization_id = company AND issuer = actor_issuer AND accepted_by = target
          AND revoked_at IS NULL;
        UPDATE webhook_organization_invitations SET revoked_at = clock_timestamp()
        WHERE organization_id = company AND issuer = actor_issuer AND accepted_by = target
          AND revoked_at IS NULL;
    END IF;
    RETURN 'revoked';
END
$$;

DO $$
DECLARE
    migration_schema name := current_schema();
    signature text;
BEGIN
    FOREACH signature IN ARRAY ARRAY[
        'webhook_lock_member_administrator(text, uuid, uuid)',
        'webhook_create_member_invitation(text, uuid, uuid, text, text, uuid[])',
        'webhook_accept_member_invitation(text, uuid, text, text)',
        'webhook_list_organization_members(text, uuid, uuid)',
        'webhook_revoke_member_access(text, uuid, uuid, uuid, boolean)'
    ] LOOP
        EXECUTE format('ALTER FUNCTION %I.%s SET search_path TO pg_catalog, %I, pg_temp',
                       migration_schema, signature, migration_schema);
        EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC', migration_schema, signature);
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app')
           AND signature NOT LIKE 'webhook_lock_member_administrator(%' THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO webhook_app',
                           migration_schema, signature);
        END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        REVOKE ALL ON webhook_member_invitations FROM webhook_app;
        REVOKE DELETE ON webhook_organization_memberships, webhook_environment_grants FROM webhook_app;
    END IF;
END
$$;
