-- Resuming an interrupted sign-in never changes the invitation or its membership.
CREATE FUNCTION webhook_can_resume_organization_invitation(
    actor_issuer text, actor_subject uuid, actor_email text, invite_token text
)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
    SELECT EXISTS (
        SELECT 1
        FROM webhook_organization_invitations AS invitation
        JOIN webhook_organization_memberships AS membership
          ON membership.organization_id = invitation.organization_id
         AND membership.issuer = invitation.issuer
         AND membership.subject = invitation.accepted_by
        WHERE invitation.token_digest = sha256(convert_to(invite_token, 'UTF8'))
          AND invitation.issuer = actor_issuer AND invitation.email = actor_email COLLATE "C"
          AND invitation.accepted_by = actor_subject AND invitation.accepted_at IS NOT NULL
          AND invitation.revoked_at IS NULL AND invitation.expires_at > statement_timestamp()
          AND membership.role = 'administrator'
    );
$$;

REVOKE ALL ON FUNCTION webhook_can_resume_organization_invitation(text, uuid, text, text) FROM PUBLIC;

DO $$
DECLARE
    migration_schema name := current_schema();
BEGIN
    EXECUTE format(
        'ALTER FUNCTION %I.webhook_can_resume_organization_invitation(text, uuid, text, text)
         SET search_path TO pg_catalog, %I, pg_temp',
        migration_schema, migration_schema
    );

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        GRANT EXECUTE ON FUNCTION webhook_can_resume_organization_invitation(text, uuid, text, text)
            TO webhook_app;
    END IF;
END
$$;
