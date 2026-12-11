CREATE TABLE webhook_ntfy_rules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    issuer text NOT NULL,
    subject uuid NOT NULL,
    endpoint_id uuid NOT NULL REFERENCES webhook_endpoints (id) ON DELETE CASCADE,
    path text[] NOT NULL CHECK (cardinality(path) BETWEEN 1 AND 8 AND array_position(path, NULL) IS NULL),
    expected jsonb NOT NULL CHECK (
        jsonb_typeof(expected) IN ('boolean', 'number', 'string', 'null')
        AND (jsonb_typeof(expected) <> 'string' OR char_length(expected #>> '{}') <= 200)
    ),
    message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 200),
    fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
    enabled_topic text CHECK (enabled_topic ~ '^whi-[0-9a-f]{32}$'),
    FOREIGN KEY (issuer, subject) REFERENCES webhook_ntfy_settings (issuer, subject) ON DELETE CASCADE,
    UNIQUE (issuer, subject, endpoint_id, fingerprint)
);

CREATE INDEX webhook_ntfy_rules_endpoint_idx
    ON webhook_ntfy_rules (endpoint_id) WHERE enabled_topic IS NOT NULL;

ALTER TABLE webhook_ntfy_jobs
    DROP CONSTRAINT webhook_ntfy_jobs_event_id_issuer_subject_key,
    ALTER COLUMN kind DROP NOT NULL,
    ADD COLUMN rule_id uuid REFERENCES webhook_ntfy_rules (id) ON DELETE CASCADE,
    ADD COLUMN message text,
    ADD UNIQUE NULLS NOT DISTINCT (event_id, issuer, subject, rule_id),
    ADD CHECK (
        (rule_id IS NULL AND kind IS NOT NULL AND message IS NULL)
        OR (rule_id IS NOT NULL AND kind IS NULL AND message IS NOT NULL AND char_length(message) BETWEEN 1 AND 200)
    );

CREATE INDEX webhook_ntfy_jobs_rule_idx ON webhook_ntfy_jobs (rule_id) WHERE rule_id IS NOT NULL;

CREATE FUNCTION webhook_ntfy_json_body(raw_body bytea)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
    RETURN convert_from(raw_body, 'UTF8')::jsonb;
EXCEPTION WHEN data_exception OR program_limit_exceeded THEN
    -- Capture still stores the original bytes if JSONB cannot represent them.
    RETURN NULL;
END;
$$;

CREATE FUNCTION webhook_ntfy_json_field(document jsonb, path text[])
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
    segment text;
BEGIN
    FOREACH segment IN ARRAY path LOOP
        IF jsonb_typeof(document) = 'object' THEN
            document := document -> segment;
        ELSIF jsonb_typeof(document) = 'array' AND segment ~ '^(0|[1-9][0-9]{0,8})$' THEN
            document := document -> segment::integer;
        ELSE
            RETURN NULL;
        END IF;
    END LOOP;
    RETURN document;
END;
$$;
