CREATE INDEX webhook_events_received_at_id_idx
    ON webhook_events (received_at DESC, id DESC);
