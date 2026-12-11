CREATE TABLE webhook_ntfy_settings (
    issuer text NOT NULL,
    subject uuid NOT NULL,
    topic text UNIQUE CHECK (topic ~ '^whi-[0-9a-f]{32}$'),
    paired boolean NOT NULL DEFAULT false,
    verified_totp boolean NOT NULL DEFAULT false CHECK (paired OR NOT verified_totp),
    events text[] NOT NULL DEFAULT '{}' CHECK (
        array_position(events, NULL) IS NULL AND events <@ ARRAY[
            'github_pr_opened', 'github_pr_merged', 'gitlab_mr_opened', 'gitlab_mr_merged'
        ] AND cardinality(events) <= 4
    ),
    pairing_digest bytea CHECK (octet_length(pairing_digest) = 32),
    pairing_attempts integer NOT NULL DEFAULT 0 CHECK (pairing_attempts BETWEEN 0 AND 4),
    last_pairing_sent_at timestamptz,
    PRIMARY KEY (issuer, subject),
    CHECK (topic IS NOT NULL OR (NOT paired AND pairing_digest IS NULL)),
    CHECK (paired OR cardinality(events) = 0),
    CHECK (pairing_digest IS NULL OR (NOT paired AND last_pairing_sent_at IS NOT NULL)),
    CHECK (pairing_digest IS NOT NULL OR pairing_attempts = 0)
);

CREATE INDEX webhook_ntfy_settings_events_idx
    ON webhook_ntfy_settings USING gin (events) WHERE paired;

CREATE TABLE webhook_ntfy_jobs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id uuid NOT NULL REFERENCES webhook_events (id) ON DELETE CASCADE,
    issuer text NOT NULL,
    subject uuid NOT NULL,
    topic text NOT NULL CHECK (topic ~ '^whi-[0-9a-f]{32}$'),
    kind text NOT NULL CHECK (kind IN (
        'github_pr_opened', 'github_pr_merged', 'gitlab_mr_opened', 'gitlab_mr_merged'
    )),
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'claimed', 'skipped', 'sent', 'failed')),
    queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (event_id, issuer, subject)
);

CREATE INDEX webhook_ntfy_jobs_queued_idx
    ON webhook_ntfy_jobs (queued_at, id) WHERE state = 'queued';
