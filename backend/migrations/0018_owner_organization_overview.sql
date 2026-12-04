CREATE FUNCTION webhook_owner_organization_overview(actor_issuer text, actor_subject uuid)
RETURNS TABLE (
    id uuid,
    name text,
    has_administrator boolean,
    invitation_pending boolean,
    reissue_email text
)
LANGUAGE sql STABLE SECURITY DEFINER AS $$
    SELECT organization.id,
           organization.name,
           members.has_administrator,
           invitation.organization_id IS NOT NULL
               AND invitation.accepted_at IS NULL
               AND invitation.revoked_at IS NULL
               AND invitation.expires_at > statement_timestamp(),
           CASE WHEN NOT members.has_members
                     AND invitation.issuer = actor_issuer
                     AND invitation.created_by = actor_subject
                     AND invitation.accepted_at IS NULL
                THEN invitation.email END
    FROM webhook_installation_owners AS owner
    CROSS JOIN webhook_organizations AS organization
    CROSS JOIN LATERAL (
        SELECT count(*) > 0 AS has_members,
               count(*) FILTER (WHERE member.role = 'administrator') > 0 AS has_administrator
        FROM webhook_organization_memberships AS member
        WHERE member.organization_id = organization.id
    ) AS members
    LEFT JOIN webhook_organization_invitations AS invitation
      ON invitation.organization_id = organization.id
    WHERE owner.issuer = actor_issuer AND owner.subject = actor_subject
    ORDER BY organization.name, organization.id
$$;

REVOKE ALL ON FUNCTION webhook_owner_organization_overview(text, uuid) FROM PUBLIC;

DO $$
DECLARE
    migration_schema name := current_schema();
BEGIN
    EXECUTE format(
        'ALTER FUNCTION %I.webhook_owner_organization_overview(text, uuid)
         SET search_path TO pg_catalog, %I, pg_temp',
        migration_schema, migration_schema
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        GRANT EXECUTE ON FUNCTION webhook_owner_organization_overview(text, uuid) TO webhook_app;
    END IF;
END
$$;
