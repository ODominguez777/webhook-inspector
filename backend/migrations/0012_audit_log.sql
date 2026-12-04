CREATE TABLE webhook_audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL,
    actor_issuer text NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL CHECK (action IN (
        'organization_created', 'initial_invitation_created', 'initial_invitation_reissued',
        'initial_invitation_accepted', 'member_invitation_created', 'member_invitation_accepted',
        'member_invitation_revoked', 'member_access_revoked', 'member_access_updated',
        'endpoint_created', 'endpoint_rotated', 'replay_requested', 'payload_downloaded',
        'organization_recovered', 'installation_owner_recovered'
    )),
    resource_id uuid NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    previous_role text CHECK (previous_role IN ('administrator', 'maintainer', 'developer')),
    new_role text CHECK (new_role IN ('administrator', 'maintainer', 'developer')),
    previous_environment_ids uuid[],
    new_environment_ids uuid[]
);

CREATE INDEX webhook_audit_organization_occurred_at
    ON webhook_audit_log (organization_id, occurred_at DESC, id DESC);

CREATE FUNCTION webhook_append_audit(
    actor_issuer text, actor_id uuid, company uuid, action text, resource_id uuid,
    previous_role text DEFAULT NULL, new_role text DEFAULT NULL,
    previous_environment_ids uuid[] DEFAULT NULL, new_environment_ids uuid[] DEFAULT NULL
)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO webhook_audit_log (
        actor_issuer, actor_id, organization_id, action, resource_id,
        previous_role, new_role, previous_environment_ids, new_environment_ids
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
$$;

-- Keep the existing authorization, locking, and return contracts inside the audited entry points.
ALTER FUNCTION webhook_create_organization_invitation(text, uuid, text, text)
    RENAME TO webhook_create_organization_invitation_unlogged;
ALTER FUNCTION webhook_reissue_initial_invitation(text, uuid, text, text)
    RENAME TO webhook_reissue_initial_invitation_unlogged;
ALTER FUNCTION webhook_accept_organization_invitation(text, uuid, text, text)
    RENAME TO webhook_accept_organization_invitation_unlogged;
ALTER FUNCTION webhook_create_member_invitation(text, uuid, uuid, text, text, uuid[])
    RENAME TO webhook_create_member_invitation_unlogged;
ALTER FUNCTION webhook_accept_member_invitation(text, uuid, text, text)
    RENAME TO webhook_accept_member_invitation_unlogged;
ALTER FUNCTION webhook_revoke_member_access(text, uuid, uuid, uuid, boolean)
    RENAME TO webhook_revoke_member_access_unlogged;

CREATE FUNCTION webhook_create_organization_invitation(
    actor_issuer text, actor_subject uuid, organization_name text, invite_email text
)
RETURNS TABLE (status text, organization_id uuid, invitation_token text)
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    SELECT result.status, result.organization_id, result.invitation_token
      INTO status, organization_id, invitation_token
    FROM webhook_create_organization_invitation_unlogged(actor_issuer, actor_subject, organization_name, invite_email) AS result;
    IF status = 'created' THEN
        PERFORM webhook_append_audit(actor_issuer, actor_subject, organization_id, 'organization_created', organization_id);
        PERFORM webhook_append_audit(actor_issuer, actor_subject, organization_id, 'initial_invitation_created', organization_id,
                                     new_role => 'administrator', new_environment_ids => '{}'::uuid[]);
    END IF;
    RETURN NEXT;
END
$$;

CREATE FUNCTION webhook_reissue_initial_invitation(
    actor_issuer text, actor_subject uuid, organization_name text, invite_email text
)
RETURNS TABLE (status text, organization_id uuid, invitation_token text)
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    SELECT result.status, result.organization_id, result.invitation_token
      INTO status, organization_id, invitation_token
    FROM webhook_reissue_initial_invitation_unlogged(actor_issuer, actor_subject, organization_name, invite_email) AS result;
    IF status = 'created' THEN
        PERFORM webhook_append_audit(actor_issuer, actor_subject, organization_id, 'initial_invitation_reissued', organization_id);
    END IF;
    RETURN NEXT;
END
$$;

CREATE FUNCTION webhook_accept_organization_invitation(
    actor_issuer text, actor_subject uuid, actor_email text, invite_token text
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    company uuid;
BEGIN
    IF NOT webhook_accept_organization_invitation_unlogged(actor_issuer, actor_subject, actor_email, invite_token) THEN
        RETURN false;
    END IF;
    SELECT organization_id INTO STRICT company FROM webhook_organization_invitations
    WHERE token_digest = sha256(convert_to(invite_token, 'UTF8'));
    PERFORM webhook_append_audit(actor_issuer, actor_subject, company, 'initial_invitation_accepted', company,
                                 new_role => 'administrator', new_environment_ids => '{}'::uuid[]);
    RETURN true;
END
$$;

CREATE FUNCTION webhook_create_member_invitation(
    actor_issuer text, actor_id uuid, company uuid, invite_email text, invite_role text, scopes uuid[]
)
RETURNS TABLE (status text, invitation_token text)
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    invite_id uuid;
BEGIN
    SELECT result.status, result.invitation_token INTO status, invitation_token
    FROM webhook_create_member_invitation_unlogged(actor_issuer, actor_id, company, invite_email, invite_role, scopes) AS result;
    IF status = 'created' THEN
        SELECT id INTO STRICT invite_id FROM webhook_member_invitations
        WHERE token_digest = sha256(convert_to(invitation_token, 'UTF8'));
        PERFORM webhook_append_audit(actor_issuer, actor_id, company, 'member_invitation_created', invite_id,
                                     new_role => invite_role, new_environment_ids => scopes);
    END IF;
    RETURN NEXT;
END
$$;

CREATE FUNCTION webhook_accept_member_invitation(
    actor_issuer text, actor_id uuid, actor_email text, invite_token text
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    result text;
    invite record;
BEGIN
    result := webhook_accept_member_invitation_unlogged(actor_issuer, actor_id, actor_email, invite_token);
    IF result = 'created' THEN
        SELECT id, organization_id, role, environment_ids INTO STRICT invite FROM webhook_member_invitations
        WHERE token_digest = sha256(convert_to(invite_token, 'UTF8'));
        PERFORM webhook_append_audit(actor_issuer, actor_id, invite.organization_id, 'member_invitation_accepted', invite.id,
                                     new_role => invite.role, new_environment_ids => invite.environment_ids);
    END IF;
    RETURN result;
END
$$;

CREATE FUNCTION webhook_revoke_member_access(
    actor_issuer text, actor_id uuid, company uuid, target uuid, pending_invitation boolean
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    result text;
BEGIN
    result := webhook_revoke_member_access_unlogged(actor_issuer, actor_id, company, target, pending_invitation);
    IF result = 'revoked' THEN
        PERFORM webhook_append_audit(actor_issuer, actor_id, company,
            CASE WHEN pending_invitation THEN 'member_invitation_revoked' ELSE 'member_access_revoked' END, target);
    END IF;
    RETURN result;
END
$$;

DO $$
DECLARE
    migration_schema name := current_schema();
    audited_function record;
    app_role_exists boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app');
    appender_signature text := 'webhook_append_audit(text, uuid, uuid, text, uuid, text, text, uuid[], uuid[])';
BEGIN
    REVOKE ALL ON webhook_audit_log FROM PUBLIC;
    EXECUTE format('ALTER FUNCTION %I.%s SET search_path TO pg_catalog, %I, pg_temp',
                   migration_schema, appender_signature, migration_schema);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC', migration_schema, appender_signature);
    IF app_role_exists THEN
        REVOKE ALL ON webhook_audit_log FROM webhook_app;
        EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM webhook_app', migration_schema, appender_signature);
    END IF;

    FOR audited_function IN SELECT * FROM (VALUES
        ('webhook_create_organization_invitation', 'text, uuid, text, text'),
        ('webhook_reissue_initial_invitation', 'text, uuid, text, text'),
        ('webhook_accept_organization_invitation', 'text, uuid, text, text'),
        ('webhook_create_member_invitation', 'text, uuid, uuid, text, text, uuid[]'),
        ('webhook_accept_member_invitation', 'text, uuid, text, text'),
        ('webhook_revoke_member_access', 'text, uuid, uuid, uuid, boolean')
    ) AS audited(name, parameters) LOOP
        EXECUTE format('ALTER FUNCTION %I.%I(%s) SET search_path TO pg_catalog, %I, pg_temp',
                       migration_schema, audited_function.name, audited_function.parameters, migration_schema);
        EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s), %I.%I(%s) FROM PUBLIC',
                       migration_schema, audited_function.name, audited_function.parameters,
                       migration_schema, audited_function.name || '_unlogged', audited_function.parameters);
        IF app_role_exists THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%I(%s) TO webhook_app',
                           migration_schema, audited_function.name, audited_function.parameters);
            EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s) FROM webhook_app',
                           migration_schema, audited_function.name || '_unlogged', audited_function.parameters);
        END IF;
    END LOOP;
END
$$;
