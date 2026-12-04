CREATE FUNCTION webhook_reissue_initial_invitation(
    actor_issuer text, actor_subject uuid, organization_name text, invite_email text
)
RETURNS TABLE (status text, organization_id uuid, invitation_token text)
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    target_organization uuid;
    invite_token text;
BEGIN
    PERFORM 1 FROM webhook_installation_owners AS owner
    WHERE owner.issuer = actor_issuer AND owner.subject = actor_subject
    FOR KEY SHARE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    -- Lock the organization before editing the invitation, as acceptance and member grants do.
    SELECT organization.id INTO target_organization
    FROM webhook_organizations AS organization
    JOIN webhook_organization_invitations AS invitation
      ON invitation.organization_id = organization.id
    WHERE organization.name COLLATE "C" = organization_name COLLATE "C"
      AND invitation.issuer = actor_issuer AND invitation.created_by = actor_subject
      AND invitation.accepted_at IS NULL
    FOR UPDATE OF organization;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    invite_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    UPDATE webhook_organization_invitations AS invitation
    SET email = invite_email,
        token_digest = sha256(convert_to(invite_token, 'UTF8')),
        expires_at = clock_timestamp() + interval '48 hours',
        revoked_at = NULL
    WHERE invitation.organization_id = target_organization
      AND invitation.issuer = actor_issuer AND invitation.created_by = actor_subject
      AND invitation.accepted_at IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM webhook_organization_memberships AS member
          WHERE member.organization_id = target_organization
      );
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text;
        RETURN;
    END IF;

    RETURN QUERY SELECT 'created'::text, target_organization, invite_token;
END
$$;

CREATE OR REPLACE FUNCTION webhook_accept_organization_invitation(
    actor_issuer text, actor_subject uuid, actor_email text, invite_token text
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    target_organization uuid;
    digest bytea := sha256(convert_to(invite_token, 'UTF8'));
BEGIN
    SELECT invitation.organization_id INTO target_organization
    FROM webhook_organization_invitations AS invitation
    WHERE invitation.token_digest = digest
      AND invitation.issuer = actor_issuer AND invitation.email = actor_email COLLATE "C";
    IF NOT FOUND THEN RETURN false; END IF;

    PERFORM 1 FROM webhook_organizations WHERE id = target_organization FOR UPDATE;

    -- A reissue may have changed the digest or email while acceptance waited for the lock.
    UPDATE webhook_organization_invitations AS invitation
    SET accepted_by = actor_subject, accepted_at = clock_timestamp()
    WHERE invitation.organization_id = target_organization
      AND invitation.token_digest = digest
      AND invitation.issuer = actor_issuer AND invitation.email = actor_email COLLATE "C"
      AND invitation.accepted_at IS NULL AND invitation.revoked_at IS NULL
      AND invitation.expires_at > clock_timestamp();
    IF NOT FOUND THEN RETURN false; END IF;

    INSERT INTO webhook_organization_memberships (issuer, subject, organization_id, role)
    VALUES (actor_issuer, actor_subject, target_organization, 'administrator')
    ON CONFLICT (issuer, subject, organization_id)
    DO UPDATE SET role = EXCLUDED.role;
    RETURN true;
END
$$;

DO $$
DECLARE
    migration_schema name := current_schema();
BEGIN
    EXECUTE format(
        'ALTER FUNCTION %I.webhook_reissue_initial_invitation(text, uuid, text, text)
         SET search_path TO pg_catalog, %I, pg_temp',
        migration_schema, migration_schema
    );
    EXECUTE format(
        'ALTER FUNCTION %I.webhook_accept_organization_invitation(text, uuid, text, text)
         SET search_path TO pg_catalog, %I, pg_temp',
        migration_schema, migration_schema
    );
    REVOKE ALL ON FUNCTION webhook_reissue_initial_invitation(text, uuid, text, text) FROM PUBLIC;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        GRANT EXECUTE ON FUNCTION webhook_reissue_initial_invitation(text, uuid, text, text)
            TO webhook_app;
    END IF;
END
$$;
