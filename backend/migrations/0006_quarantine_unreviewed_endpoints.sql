ALTER TABLE webhook_endpoints
    ADD COLUMN review_pending boolean NOT NULL DEFAULT false;

UPDATE webhook_endpoints SET review_pending = true
WHERE environment_id = '00000000-0000-4000-8000-000000000003';

CREATE OR REPLACE FUNCTION webhook_can_access_endpoint(actor jsonb, endpoint uuid, write_access boolean)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT actor IS NULL OR EXISTS (
        SELECT 1 FROM webhook_endpoints AS candidate
        WHERE candidate.id = endpoint
          AND NOT candidate.review_pending
          AND webhook_can_access_environment(actor, candidate.environment_id, write_access)
    )
$$;
