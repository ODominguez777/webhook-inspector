CREATE TABLE webhook_endpoints (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ingest_key text NOT NULL UNIQUE,
    name text NOT NULL
);

CREATE TABLE webhook_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    endpoint_id uuid NOT NULL REFERENCES webhook_endpoints (id),
    received_at timestamptz NOT NULL DEFAULT now(),
    method text NOT NULL,
    request_target text NOT NULL,
    headers jsonb NOT NULL,
    body bytea NOT NULL,
    CONSTRAINT webhook_events_headers_array CHECK (jsonb_typeof(headers) = 'array')
);

CREATE INDEX webhook_events_endpoint_received_at_id_idx
    ON webhook_events (endpoint_id, received_at DESC, id DESC);
