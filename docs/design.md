# Webhook Inspector — first-release design

Webhook Inspector is a GitHub portfolio project for developers who need to see what a webhook sender submitted, check what happened during delivery, and replay a captured event after fixing a downstream issue.

## First-release requirements

- Capture requests at a stable inbound endpoint and record the method, request target, capture time, headers, and original body bytes. Preserve repeated header values and accept empty, non-JSON, and binary bodies within the configured size limit.
- Display captured requests in an event inspector with headers, payload, and delivery history. Show formatted JSON when parsing succeeds and provide access to the original bytes.
- Forward each event to its configured destination when forwarding is enabled. Acknowledge capture only after persistence succeeds, independently of the downstream response.
- Replay a stored event on demand and append a new delivery attempt to its history. Keep the captured event and previous attempts intact.
- Require operator authentication for self-hosted event reads, body downloads, replay, and destination configuration.
- Ship a self-hosted deployment and a public portfolio demo where each visitor can replay a synthetic event and see the result in their own session.

The following architecture details are proposed defaults for this draft.

## Architecture

Use a Rust modular monolith with Axum for inbound HTTP, Tokio for background delivery, and PostgreSQL accessed through SQLx. Next.js serves the operator interface and uses the Axum API. Run capture, inspection, configuration, and delivery modules in the same Rust process.

Application services coordinate use cases. The domain models and application ports have no dependency on Axum, SQLx, or the outbound HTTP client. Inbound Axum handlers call the services, a SQLx adapter implements the store, and an HTTP adapter implements the sender. PostgreSQL stores captured events and durable delivery work so capture and initial enqueue can share a transaction. This keeps deployment to the frontend, backend, and database.

## Webhook flow

```mermaid
sequenceDiagram
    participant P as Webhook producer
    participant A as Axum API
    participant S as PostgreSQL
    participant W as Tokio worker
    participant D as Configured destination
    participant U as Next.js inspector

    P->>A: Submit webhook
    A->>S: Insert event and queue initial attempt if configured
    S-->>A: Commit
    A-->>P: 202 Accepted
    opt Forwarding enabled
        W->>S: Claim queued attempt and load event
        W->>D: Send stored body and eligible headers
        Note over W,D: Delivery may end with an HTTP response or a send failure
        W->>S: Record attempt outcome
    end
    U->>A: Read event and attempt history
    A->>S: Load event and attempts
    A-->>U: Return inspector data
    U->>A: Request manual replay with a replay key
    A->>S: Find an existing attempt for this event and key
    alt Replay key already used
        S-->>A: Existing attempt
        A-->>U: Existing attempt ID and state
    else New replay key
        alt Destination enabled
            A->>S: Queue attempt with current destination URL
            S-->>A: Commit
            A-->>U: 202 Accepted with new attempt ID
            Note over W,S: Worker processes the replay through the same delivery path
        else No enabled destination
            A-->>U: 409 Conflict
        end
    end
```

## Database relationships

```mermaid
erDiagram
    WEBHOOK_ENDPOINT ||--o{ WEBHOOK_EVENT : captures
    WEBHOOK_ENDPOINT ||--o| FORWARD_DESTINATION : configures
    WEBHOOK_EVENT ||--o{ DELIVERY_ATTEMPT : records

    WEBHOOK_ENDPOINT {
        uuid id PK
        text ingest_key UK
        text name
    }
    FORWARD_DESTINATION {
        uuid endpoint_id PK, FK
        text url
        boolean enabled
    }
    WEBHOOK_EVENT {
        uuid id PK
        uuid endpoint_id FK
        timestamptz received_at
        text method
        text request_target
        jsonb headers
        bytea body
    }
    DELIVERY_ATTEMPT {
        uuid id PK
        uuid event_id FK
        text trigger
        text destination_url
        text state
        timestamptz queued_at
        timestamptz started_at
        uuid lease_owner
        timestamptz lease_expires_at
        timestamptz finished_at
        int response_status
        text error_kind
        uuid replay_key
    }
```

Store the body as `bytea` and headers as a JSON array of name/value pairs with byte-safe values. The capture boundary preserves the body bytes received by the application and the header values exposed by the HTTP stack. Keep the original request target in protected capture storage. Redact the ingest key from targets returned by the inspector API and from routine application and proxy access logs.

Store one destination configuration per endpoint and snapshot its URL into each queued attempt. A new replay uses the endpoint's current enabled destination at enqueue time. If none is enabled, return a conflict and keep the event available for inspection.

## Rust structs and traits

```mermaid
classDiagram
    class WebhookEvent {
        +Uuid id
        +Uuid endpoint_id
        +String method
        +String request_target
        +Vec~StoredHeader~ headers
        +Bytes body
    }
    class StoredHeader {
        +String name
        +Bytes value
    }
    class ForwardDestination {
        +Uuid endpoint_id
        +String url
        +bool enabled
    }
    class DeliveryAttempt {
        +Uuid id
        +Uuid event_id
        +DeliveryTrigger trigger
        +String destination_url
        +DeliveryState state
    }
    class WebhookStore {
        <<interface>>
        +capture()
        +read_event()
        +list_attempts()
        +enqueue_replay()
        +claim_attempt()
        +finish_attempt()
        +expire_leases()
    }
    class DeliverySender {
        <<interface>>
        +send(event, attempt)
    }
    class WebhookService
    class DeliveryWorker
    class AxumHandlers
    class SqlxWebhookStore
    class HttpDeliverySender

    WebhookEvent *-- StoredHeader
    WebhookEvent "1" --> "0..*" DeliveryAttempt
    AxumHandlers --> WebhookService
    WebhookService --> WebhookStore
    DeliveryWorker --> WebhookStore
    DeliveryWorker --> DeliverySender
    SqlxWebhookStore ..|> WebhookStore
    HttpDeliverySender ..|> DeliverySender
```

The store owns transaction boundaries for capture and enqueue, replay and destination lookup, and attempt claiming. Enforce uniqueness on `(event_id, replay_key)` in PostgreSQL for manual attempts. After authenticating the operator, look up the replay key before checking the current destination. Reusing the key returns the existing attempt even if the destination was edited or disabled after enqueue. Concurrent requests with the same key resolve to the same attempt. A deliberate new replay uses a new key.

## Delivery states

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Sending: Worker claims attempt
    Sending --> Succeeded: HTTP 2xx
    Sending --> Failed: HTTP non-2xx or failure before sending
    Sending --> Unknown: Possibly sent without definitive response or lease expired
    Succeeded --> [*]
    Failed --> [*]
    Unknown --> [*]
```

The worker claims queued rows atomically and sends outside the database transaction. It uses a bounded HTTP deadline shorter than the lease and records the outcome only while the attempt still belongs to that claim. A received non-2xx status or a failure known to occur before sending is `Failed`. If the worker has no definitive response and the request may have reached the destination, record `Unknown`. This includes a dropped connection after sending, an ambiguous timeout, and an expired worker lease. Manual replay creates a separate queued attempt from any prior state and may repeat downstream side effects. The first release uses manual replay for recovery.

Send the captured method and unchanged body bytes. The configured destination URL supplies the outbound path and query. Strip hop-by-hop fields and any fields named by `Connection` before building the outbound request. Preserve eligible `Content-Type` and `Content-Encoding` fields so the destination can interpret the stored representation. Preserve an eligible `Idempotency-Key` so the destination can deduplicate a replay. Recalculate transport headers, omit inbound host overrides and captured credentials by default, and keep redirects disabled.

## Event inspector

- Use an event list and detail pane on desktop. On narrow screens, open the selected event as a dedicated view.
- Show method, redacted request path, capture time, and latest delivery state in the event list. Give the selected event a shareable detail URL within the operator interface.
- Use **Headers**, **Payload**, and **Delivery** tabs. Show repeated headers as distinct rows and mask sensitive values by default. Use a readable monospace payload viewer with formatted JSON, a raw view where readable, and an original-byte download.
- Show the destination used, trigger, timestamps, and response status or error on each attempt. Show the current destination beside Replay before submission. If the latest attempt is `Unknown`, show “The destination may have processed this request” beside Replay. After replay is accepted, show the new queued row and refresh its state.
- Design explicit empty, loading, error, and capture-only states. Use text labels alongside status colors and support keyboard navigation through the list and tabs.

## Public demo

Seed an inspectable synthetic event with a failed attempt. Replay it through the built-in simulator so the visitor sees the new successful attempt alongside the original failure. Scope replay attempts to the visitor's session so each visitor starts with the same fixture history. Disable public ingestion and destination editing. Demo replay uses the simulator exclusively.

## Release acceptance

- A captured JSON request can be inspected and forwarded, and its stored, downloaded, and forwarded body bytes match the input. Non-JSON, empty, and binary bodies remain inspectable or downloadable.
- A compressed webhook reaches the configured path and query with its original compressed bytes and matching `Content-Type` and `Content-Encoding`.
- A downstream failure appears in delivery history. After an operator fixes the destination, replay produces a new attempt linked to the original event and leaves the first outcome visible.
- If the API accepts a replay and its response is lost, resubmitting the same key after a destination edit or disable returns the original attempt ID and creates no additional attempt.
- Queued attempts survive a process restart. If the test destination drops the connection after receiving the request and before returning a status, the attempt appears as `Unknown`, shows the uncertainty message, and remains eligible for manual replay. An expired worker lease also produces `Unknown`.
- An unauthenticated client cannot read events, download bodies, replay events, or change destinations on a self-hosted instance. The ingest key is redacted from inspector responses and routine logs.
- A demo visitor can open the seeded failed event, replay it, and see the original failure and the new success. A second visitor's session starts with the original fixture history.

## First-release decisions

- Self-hosted operator access uses an expiring browser session and a separate server-side API token. The demo uses its own session namespace and runs without a backend connection.
- The default capture body ceiling is 2 MiB. Operators can lower it through configuration. The recent event list returns 50 rows, and endpoint and attempt history APIs provide pages of up to 100. The forwarder records response status without retaining the response body.
- Each delivery has an eight-second deadline and a 30-second claim lease. The destination policy validates and pins effective addresses, blocks infrastructure-sensitive destinations, and allows a private receiver only through an explicit operator-managed host and port entry.
- Captured requests and attempt history are retained until an operator removes them from PostgreSQL. There is no automatic purge of operator data.
