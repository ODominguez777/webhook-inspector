CREATE TABLE webhook_organization_memberships (
    issuer text NOT NULL,
    subject uuid NOT NULL,
    organization_id uuid NOT NULL REFERENCES webhook_organizations (id),
    role text NOT NULL CHECK (role IN ('administrator', 'maintainer', 'developer')),
    PRIMARY KEY (issuer, subject, organization_id)
);

CREATE TABLE webhook_environment_grants (
    issuer text NOT NULL,
    subject uuid NOT NULL,
    organization_id uuid NOT NULL,
    environment_id uuid NOT NULL REFERENCES webhook_environments (id),
    PRIMARY KEY (issuer, subject, organization_id, environment_id),
    FOREIGN KEY (issuer, subject, organization_id)
        REFERENCES webhook_organization_memberships (issuer, subject, organization_id)
        ON DELETE CASCADE
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        REVOKE INSERT, UPDATE ON webhook_organization_memberships, webhook_environment_grants
            FROM webhook_app;
    END IF;
END
$$;

CREATE FUNCTION webhook_can_administer(actor jsonb, company uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT actor IS NULL OR EXISTS (
        SELECT 1 FROM webhook_organization_memberships AS member
        WHERE member.organization_id = company
          AND member.issuer = actor->>'issuer'
          AND member.subject = (actor->>'subject')::uuid
          AND member.role = 'administrator'
          AND actor->>'aal' = 'aal2'
    )
$$;

CREATE FUNCTION webhook_can_access_environment(actor jsonb, environment uuid, write_access boolean)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT actor IS NULL OR EXISTS (
        SELECT 1
        FROM webhook_environments AS env
        JOIN webhook_projects AS project ON project.id = env.project_id
        JOIN webhook_organization_memberships AS member ON member.organization_id = project.organization_id
        WHERE env.id = environment
          AND member.issuer = actor->>'issuer'
          AND member.subject = (actor->>'subject')::uuid
          AND (
              (member.role = 'administrator' AND actor->>'aal' = 'aal2')
              OR (
                  (member.role = 'maintainer' OR (member.role = 'developer' AND NOT write_access))
                  AND EXISTS (
                      SELECT 1 FROM webhook_environment_grants AS grant_row
                      WHERE grant_row.issuer = member.issuer AND grant_row.subject = member.subject
                        AND grant_row.organization_id = member.organization_id
                        AND grant_row.environment_id = env.id
                  )
              )
          )
    )
$$;

CREATE FUNCTION webhook_can_access_endpoint(actor jsonb, endpoint uuid, write_access boolean)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT actor IS NULL OR EXISTS (
        SELECT 1 FROM webhook_endpoints AS candidate
        WHERE candidate.id = endpoint
          AND webhook_can_access_environment(actor, candidate.environment_id, write_access)
    )
$$;
