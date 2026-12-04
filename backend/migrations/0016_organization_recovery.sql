CREATE TABLE webhook_organization_recovery_invitations (
    company uuid PRIMARY KEY REFERENCES webhook_organizations (id),
    issuer text NOT NULL,
    email text COLLATE "C" NOT NULL CHECK (octet_length(email) BETWEEN 3 AND 254),
    nominated_by uuid NOT NULL,
    token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
    reason text NOT NULL CHECK (reason IN (
        'administrator_departed', 'administrator_unavailable', 'administrator_access_lost'
    )),
    expires_at timestamptz NOT NULL,
    accepted_by uuid
);

ALTER TABLE webhook_audit_log ADD COLUMN recovery_reason text CHECK (
    recovery_reason IS NULL OR (
        action IN ('organization_recovery_invited', 'organization_recovered')
        AND recovery_reason IN (
            'administrator_departed', 'administrator_unavailable', 'administrator_access_lost'
        )
    )
);
ALTER TABLE webhook_audit_log DROP CONSTRAINT webhook_audit_log_action_check;
ALTER TABLE webhook_audit_log ADD CONSTRAINT webhook_audit_log_action_check CHECK (action IN (
    'organization_created', 'initial_invitation_created', 'initial_invitation_reissued',
    'initial_invitation_accepted', 'member_invitation_created', 'member_invitation_accepted',
    'member_invitation_revoked', 'member_access_revoked', 'member_access_updated',
    'endpoint_created', 'endpoint_rotated', 'replay_requested', 'payload_downloaded',
    'organization_recovery_invited', 'organization_recovered', 'installation_owner_recovered'
));

CREATE FUNCTION webhook_create_organization_recovery(
    actor_issuer text, actor_id uuid, organization_name text, representative_email text, recovery_reason text
)
RETURNS TABLE (status text, organization_id uuid, invitation_token text)
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    target_company uuid;
    token text;
BEGIN
    PERFORM 1 FROM webhook_installation_owners AS owner
    WHERE owner.issuer = actor_issuer AND owner.subject = actor_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    IF recovery_reason IS NULL OR recovery_reason NOT IN (
        'administrator_departed', 'administrator_unavailable', 'administrator_access_lost'
    ) THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    SELECT organization.id INTO target_company FROM webhook_organizations AS organization
    WHERE organization.name COLLATE "C" = organization_name COLLATE "C"
    FOR UPDATE;
    IF NOT FOUND OR EXISTS (
        SELECT 1 FROM webhook_organization_memberships AS member
        WHERE member.organization_id = target_company AND member.role = 'administrator'
    ) THEN
        RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    INSERT INTO webhook_organization_recovery_invitations (
        company, issuer, email, nominated_by, token_digest, reason, expires_at
    ) VALUES (
        target_company, actor_issuer, representative_email, actor_id,
        sha256(convert_to(token, 'UTF8')), recovery_reason, clock_timestamp() + interval '48 hours'
    ) ON CONFLICT (company) DO UPDATE SET
        issuer = EXCLUDED.issuer, email = EXCLUDED.email, nominated_by = EXCLUDED.nominated_by,
        token_digest = EXCLUDED.token_digest, reason = EXCLUDED.reason,
        expires_at = EXCLUDED.expires_at, accepted_by = NULL;

    INSERT INTO webhook_audit_log (
        organization_id, actor_issuer, actor_id, action, resource_id, new_role, recovery_reason
    ) VALUES (
        target_company, actor_issuer, actor_id, 'organization_recovery_invited', target_company,
        'administrator', recovery_reason
    );
    RETURN QUERY SELECT 'created'::text, target_company, token;
END
$$;

CREATE FUNCTION webhook_accept_organization_recovery(
    actor_issuer text, actor_id uuid, actor_email text, invite_token text
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    target_company uuid;
    nominator uuid;
    token_digest_value bytea := sha256(convert_to(invite_token, 'UTF8'));
    nomination webhook_organization_recovery_invitations;
BEGIN
    SELECT invitation.company, invitation.nominated_by INTO target_company, nominator
    FROM webhook_organization_recovery_invitations AS invitation
    WHERE invitation.token_digest = token_digest_value AND invitation.issuer = actor_issuer
      AND invitation.email = actor_email COLLATE "C";
    IF NOT FOUND THEN RETURN false; END IF;

    -- Keep owner and organization locks in the same order as issuance.
    PERFORM 1 FROM webhook_installation_owners AS owner
    WHERE owner.issuer = actor_issuer AND owner.subject = nominator
    FOR KEY SHARE;
    IF NOT FOUND THEN RETURN false; END IF;

    PERFORM 1 FROM webhook_organizations WHERE id = target_company FOR UPDATE;
    SELECT * INTO nomination FROM webhook_organization_recovery_invitations AS invitation
    WHERE invitation.company = target_company AND invitation.token_digest = token_digest_value
      AND invitation.nominated_by = nominator
      AND invitation.issuer = actor_issuer AND invitation.email = actor_email COLLATE "C"
      AND invitation.accepted_by IS NULL AND invitation.expires_at > clock_timestamp();
    IF NOT FOUND OR EXISTS (
        SELECT 1 FROM webhook_organization_memberships AS member
        WHERE member.organization_id = target_company AND member.role = 'administrator'
    ) THEN RETURN false; END IF;

    IF actor_id = nomination.nominated_by OR EXISTS (
        SELECT 1 FROM webhook_installation_owners AS owner
        WHERE owner.issuer = actor_issuer AND owner.subject = actor_id
    ) THEN RETURN false; END IF;

    INSERT INTO webhook_organization_memberships (issuer, subject, organization_id, role)
    VALUES (actor_issuer, actor_id, target_company, 'administrator')
    ON CONFLICT (issuer, subject, organization_id) DO UPDATE SET role = EXCLUDED.role;

    DELETE FROM webhook_environment_grants AS grant_row
    WHERE grant_row.issuer = actor_issuer AND grant_row.subject = actor_id
      AND grant_row.organization_id = target_company;
    UPDATE webhook_organization_recovery_invitations SET accepted_by = actor_id
    WHERE company = target_company;

    INSERT INTO webhook_audit_log (
        organization_id, actor_issuer, actor_id, action, resource_id, new_role, recovery_reason
    ) VALUES (
        target_company, actor_issuer, actor_id, 'organization_recovered', actor_id,
        'administrator', nomination.reason
    );
    RETURN true;
END
$$;

DROP FUNCTION webhook_list_organization_audit(text, uuid, uuid);
CREATE FUNCTION webhook_list_organization_audit(actor_issuer text, viewer_id uuid, company uuid)
RETURNS TABLE (
    id uuid, actor_id uuid, action text, resource_id uuid, occurred_at timestamptz,
    previous_role text, new_role text, previous_environment_ids uuid[], new_environment_ids uuid[],
    recovery_reason text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM webhook_organization_memberships AS member
        WHERE member.organization_id = company AND member.issuer = actor_issuer
          AND member.subject = viewer_id AND member.role = 'administrator'
    ) THEN
        RAISE EXCEPTION 'Organization audit requires an administrator' USING ERRCODE = 'insufficient_privilege';
    END IF;

    RETURN QUERY
        SELECT entry.id, entry.actor_id, entry.action, entry.resource_id, entry.occurred_at,
               entry.previous_role, entry.new_role, entry.previous_environment_ids, entry.new_environment_ids,
               entry.recovery_reason
        FROM webhook_audit_log AS entry
        WHERE entry.organization_id = company
        ORDER BY entry.occurred_at DESC, entry.id DESC
        LIMIT 50;
END
$$;

DO $$
DECLARE
    migration_schema name := current_schema();
    signature text;
    app_role_exists boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app');
BEGIN
    IF app_role_exists THEN
        REVOKE ALL ON webhook_organization_recovery_invitations FROM webhook_app;
    END IF;
    FOREACH signature IN ARRAY ARRAY[
        'webhook_create_organization_recovery(text, uuid, text, text, text)',
        'webhook_accept_organization_recovery(text, uuid, text, text)',
        'webhook_list_organization_audit(text, uuid, uuid)'
    ] LOOP
        EXECUTE format('ALTER FUNCTION %I.%s SET search_path TO pg_catalog, %I, pg_temp',
                       migration_schema, signature, migration_schema);
        EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC', migration_schema, signature);
        IF app_role_exists THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO webhook_app', migration_schema, signature);
        END IF;
    END LOOP;
END
$$;
