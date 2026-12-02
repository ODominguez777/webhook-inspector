export type DeliveryState = "capture_only" | AttemptState;
type AttemptState = "queued" | "sending" | "succeeded" | "failed" | "unknown";

export type EventSummary = {
    id: string;
    endpoint_id: string;
    method: string;
    received_at: string;
    request_path: string;
    delivery_state: DeliveryState;
};

export type CapturedHeader = {
    name: string;
    value: string;
    encoding: "text" | "base64";
    redacted: boolean;
};

export type CapturedEvent = EventSummary & { headers: CapturedHeader[] };

export type Payload = {
    kind: "text" | "binary" | "empty";
    text: string | null;
    size_bytes: number;
};

export type Attempt = {
    id: string;
    event_id: string;
    trigger: "forward" | "replay";
    destination_url: string;
    state: AttemptState;
    queued_at: string;
    started_at: string | null;
    finished_at: string | null;
    response_status: number | null;
    error_kind: string | null;
};

export type AttemptsPage = { attempts: Attempt[]; next_before: string | null };

export type Environment = {
    id: string;
    name: string;
    project_id: string;
    project_name: string;
    organization_id: string;
    organization_name: string;
};

export type Endpoint = {
    id: string;
    name: string;
    ingest_key: string;
    environment_id: string;
};
export type Destination = { url: string; enabled: boolean };
export type ReplayResponse = Pick<Attempt, "id" | "state">;

export const uuidPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function eventUrl(id: string): string {
    return `/events/${id}`;
}
