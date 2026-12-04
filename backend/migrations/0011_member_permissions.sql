CREATE FUNCTION webhook_update_member_permissions(
    actor_issuer text, actor_id uuid, company uuid, target uuid, new_role text, scopes uuid[]
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    old_role text;
    old_scopes uuid[];
    new_scopes uuid[];
BEGIN
    IF target = actor_id OR NOT webhook_lock_member_administrator(actor_issuer, actor_id, company) THEN
        RETURN 'forbidden';
    END IF;

    SELECT member.role INTO old_role
    FROM webhook_organization_memberships AS member
    WHERE member.organization_id = company AND member.issuer = actor_issuer AND member.subject = target
    FOR UPDATE;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;

    IF NOT COALESCE(
        CASE
            WHEN new_role = 'administrator' THEN cardinality(scopes) = 0
            WHEN new_role IN ('maintainer', 'developer') THEN cardinality(scopes) BETWEEN 1 AND 50
            ELSE false
        END,
        false
    ) OR cardinality(scopes) <> (
        SELECT count(*)
        FROM webhook_environments AS environment
        JOIN webhook_projects AS project ON project.id = environment.project_id
        WHERE project.organization_id = company AND environment.id = ANY(scopes)
    ) THEN
        RETURN 'invalid';
    END IF;

    old_scopes := ARRAY(
        SELECT grant_row.environment_id FROM webhook_environment_grants AS grant_row
        WHERE grant_row.organization_id = company AND grant_row.issuer = actor_issuer AND grant_row.subject = target
        ORDER BY grant_row.environment_id
    );
    new_scopes := ARRAY(SELECT scope FROM unnest(scopes) AS scope ORDER BY scope);
    IF old_role = new_role AND old_scopes = new_scopes THEN RETURN 'updated'; END IF;

    UPDATE webhook_organization_memberships
    SET role = new_role
    WHERE organization_id = company AND issuer = actor_issuer AND subject = target;

    DELETE FROM webhook_environment_grants
    WHERE organization_id = company AND issuer = actor_issuer AND subject = target;
    INSERT INTO webhook_environment_grants (issuer, subject, organization_id, environment_id)
    SELECT actor_issuer, target, company, scope
    FROM unnest(new_scopes) AS scope;

    -- Migration 0012 defines the audit writer used by this transaction.
    PERFORM webhook_append_audit(
        actor_issuer, actor_id, company, 'member_access_updated', target,
        old_role, new_role, old_scopes, new_scopes
    );
    RETURN 'updated';
END
$$;

DO $$
DECLARE
    migration_schema name := current_schema();
BEGIN
    EXECUTE format(
        'ALTER FUNCTION %I.webhook_update_member_permissions(text, uuid, uuid, uuid, text, uuid[])
         SET search_path TO pg_catalog, %I, pg_temp',
        migration_schema, migration_schema
    );
    REVOKE ALL ON FUNCTION webhook_update_member_permissions(text, uuid, uuid, uuid, text, uuid[]) FROM PUBLIC;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        GRANT EXECUTE ON FUNCTION webhook_update_member_permissions(text, uuid, uuid, uuid, text, uuid[]) TO webhook_app;
    END IF;
END
$$;
