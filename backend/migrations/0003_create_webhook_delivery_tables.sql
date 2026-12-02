CREATE TABLE webhook_forward_destinations (
    endpoint_id uuid PRIMARY KEY REFERENCES webhook_endpoints (id),
    url text NOT NULL CHECK (length(url) BETWEEN 1 AND 4096),
    enabled boolean NOT NULL
);

CREATE TABLE webhook_delivery_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES webhook_events (id),
    trigger text NOT NULL CHECK (trigger IN ('forward', 'replay')),
    destination_url text NOT NULL CHECK (length(destination_url) BETWEEN 1 AND 4096),
    state text NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued', 'sending', 'succeeded', 'failed', 'unknown')),
    queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    started_at timestamptz,
    finished_at timestamptz,
    response_status integer CHECK (response_status BETWEEN 100 AND 999),
    error_kind text,
    lease_owner uuid,
    lease_expires_at timestamptz,
    replay_key uuid,
    CONSTRAINT webhook_delivery_attempts_replay_key_check
        CHECK ((trigger = 'replay') = (replay_key IS NOT NULL)),
    CONSTRAINT webhook_delivery_attempts_replay_key_unique UNIQUE (event_id, replay_key),
    CONSTRAINT webhook_delivery_attempts_started_check
        CHECK ((state <> 'queued') = (started_at IS NOT NULL)),
    CONSTRAINT webhook_delivery_attempts_finished_check
        CHECK ((state IN ('succeeded', 'failed', 'unknown')) = (finished_at IS NOT NULL)),
    CONSTRAINT webhook_delivery_attempts_lease_check
        CHECK ((state = 'sending') = (lease_owner IS NOT NULL)
            AND (state = 'sending') = (lease_expires_at IS NOT NULL)),
    CONSTRAINT webhook_delivery_attempts_outcome_check
        CHECK (CASE state
            WHEN 'succeeded' THEN response_status IS NOT NULL
                AND response_status BETWEEN 200 AND 299 AND error_kind IS NULL
            WHEN 'failed' THEN (response_status IS NOT NULL
                AND response_status NOT BETWEEN 200 AND 299 AND error_kind IS NULL)
                OR (response_status IS NULL AND error_kind IS NOT NULL)
            WHEN 'unknown' THEN response_status IS NULL AND error_kind IS NOT NULL
            ELSE response_status IS NULL AND error_kind IS NULL
        END)
);

CREATE UNIQUE INDEX webhook_delivery_attempts_forward_event_idx
    ON webhook_delivery_attempts (event_id) WHERE trigger = 'forward';

CREATE INDEX webhook_delivery_attempts_event_queued_idx
    ON webhook_delivery_attempts (event_id, queued_at DESC, id DESC);

CREATE INDEX webhook_delivery_attempts_queued_idx
    ON webhook_delivery_attempts (queued_at, id) WHERE state = 'queued';

CREATE INDEX webhook_delivery_attempts_expired_idx
    ON webhook_delivery_attempts (lease_expires_at) WHERE state = 'sending';
