CREATE FUNCTION webhook_audit_inspection(actor jsonb, operation text, resource uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    endpoint_id uuid;
    company uuid;
BEGIN
    IF operation NOT IN ('endpoint_created', 'endpoint_rotated', 'replay_requested', 'payload_downloaded') THEN
        RETURN false;
    END IF;
    -- The private shared-password mode has no individual actor to record.
    IF actor IS NULL THEN RETURN true; END IF;

    IF operation IN ('endpoint_created', 'endpoint_rotated') THEN
        endpoint_id := resource;
    ELSE
        SELECT event.endpoint_id INTO endpoint_id FROM webhook_events AS event WHERE event.id = resource;
    END IF;

    SELECT project.organization_id INTO company
    FROM webhook_endpoints AS endpoint
    JOIN webhook_environments AS environment ON environment.id = endpoint.environment_id
    JOIN webhook_projects AS project ON project.id = environment.project_id
    WHERE endpoint.id = endpoint_id AND NOT endpoint.review_pending
      AND webhook_can_access_environment(actor, environment.id, operation <> 'payload_downloaded');
    IF NOT FOUND THEN RETURN false; END IF;

    PERFORM webhook_append_audit(actor->>'issuer', (actor->>'subject')::uuid, company, operation, resource);
    RETURN true;
END
$$;

DO $$
BEGIN
    EXECUTE format('ALTER FUNCTION %I.webhook_audit_inspection(jsonb, text, uuid)
                    SET search_path TO pg_catalog, %I, pg_temp', current_schema(), current_schema());
    REVOKE ALL ON FUNCTION webhook_audit_inspection(jsonb, text, uuid) FROM PUBLIC;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'webhook_app') THEN
        GRANT EXECUTE ON FUNCTION webhook_audit_inspection(jsonb, text, uuid) TO webhook_app;
    END IF;
END
$$;
