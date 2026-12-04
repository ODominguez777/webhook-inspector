CREATE FUNCTION webhook_list_organization_audit(actor_issuer text, viewer_id uuid, company uuid)
RETURNS TABLE (
    id uuid, actor_id uuid, action text, resource_id uuid, occurred_at timestamptz,
    previous_role text, new_role text, previous_environment_ids uuid[], new_environment_ids uuid[]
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
               entry.previous_role, entry.new_role, entry.previous_environment_ids, entry.new_environment_ids
        FROM webhook_audit_log AS entry
        WHERE entry.organization_id = company
        ORDER BY entry.occurred_at DESC, entry.id DESC
        LIMIT 50;
END
$$;

DO $$
DECLARE
    migration_schema name := current_schema();
BEGIN
    EXECUTE format(
        'ALTER FUNCTION %I.webhook_list_organization_audit(text, uuid, uuid)
         SET search_path TO pg_catalog, %I, pg_temp',
        migration_schema, migration_schema
    );
    REVOKE ALL ON FUNCTION webhook_list_organization_audit(text, uuid, uuid) FROM PUBLIC;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        GRANT EXECUTE ON FUNCTION webhook_list_organization_audit(text, uuid, uuid) TO webhook_app;
    END IF;
END
$$;
