import "server-only";
import { randomUUID } from "node:crypto";
import type {
    Attempt,
    CapturedEvent,
    Destination,
    Payload,
} from "@/lib/contracts";
import { attachment, json, problem } from "./http";
import type { inspectionRoute } from "./inspection-route";

const endpointId = "b6f2c159-7aee-4cc8-8fed-223798955238";
const fixtureId = "e72eb819-2323-459a-a38f-b477583e3290";
const simulator: Destination = {
    url: "https://payments.example.test/webhooks",
    enabled: true,
};
const fixtureBody = JSON.stringify({
    id: "evt_8Sq3mP7k",
    type: "checkout.session.completed",
    created: 1789562430,
    livemode: false,
    data: {
        object: {
            id: "cs_demo_Kx7cT2",
            object: "checkout.session",
            amount_total: 4900,
            currency: "usd",
            payment_status: "paid",
            customer_email: "taylor@example.test",
            metadata: {
                order_id: "ord_1042",
                source: "storefront",
            },
        },
    },
});

const fixture: CapturedEvent = {
    id: fixtureId,
    endpoint_id: endpointId,
    method: "POST",
    received_at: "2026-09-16T14:00:30.412Z",
    request_path: "/webhooks/[redacted]",
    delivery_state: "failed",
    headers: [
        {
            name: "content-type",
            value: "application/json",
            encoding: "text",
            redacted: false,
        },
        {
            name: "user-agent",
            value: "Example Payments/1.0",
            encoding: "text",
            redacted: false,
        },
        {
            name: "x-webhook-topic",
            value: "checkout.session.completed",
            encoding: "text",
            redacted: false,
        },
        {
            name: "x-webhook-trace",
            value: "test-account",
            encoding: "text",
            redacted: false,
        },
        {
            name: "x-webhook-trace",
            value: "payments",
            encoding: "text",
            redacted: false,
        },
        {
            name: "x-webhook-context",
            value: "Y2hlY2tvdXT/",
            encoding: "base64",
            redacted: false,
        },
        {
            name: "authorization",
            value: "[redacted]",
            encoding: "text",
            redacted: true,
        },
    ],
};

const initial: Attempt = {
    id: "c5794a01-caa4-4c68-9f97-02f5209c2fe4",
    event_id: fixtureId,
    trigger: "forward",
    destination_url: simulator.url,
    state: "failed",
    queued_at: "2026-09-16T14:00:30.419Z",
    started_at: "2026-09-16T14:00:30.429Z",
    finished_at: "2026-09-16T14:00:30.758Z",
    response_status: 503,
    error_kind: null,
};

const sampleEvents: {
    event: CapturedEvent;
    body: string | Uint8Array;
    payload: Payload;
}[] = [
    {
        event: fixture,
        body: fixtureBody,
        payload: {
            kind: "text",
            text: fixtureBody,
            size_bytes: Buffer.byteLength(fixtureBody),
        },
    },
    {
        event: {
            ...fixture,
            id: "4d770e39-1635-4d16-a0a7-6b423207ee7e",
            received_at: "2026-09-16T13:54:12.298Z",
            request_path: "/webhooks/[redacted]?source=status",
            delivery_state: "capture_only",
            headers: [
                {
                    name: "accept",
                    value: "*/*",
                    encoding: "text",
                    redacted: false,
                },
            ],
            method: "GET",
            endpoint_id: "88caf5cf-a3d8-4e64-8de0-b3fc4ce15312",
        },
        body: "",
        payload: { kind: "empty", text: null, size_bytes: 0 },
    },
    {
        event: {
            ...fixture,
            id: "220abe89-6d06-4329-b4e3-8d565f084902",
            received_at: "2026-09-16T13:46:20.163Z",
            request_path: "/webhooks/[redacted]?source=trace",
            delivery_state: "capture_only",
            headers: [
                {
                    name: "content-type",
                    value: "application/octet-stream",
                    encoding: "text",
                    redacted: false,
                },
            ],
            method: "PUT",
            endpoint_id: "88caf5cf-a3d8-4e64-8de0-b3fc4ce15312",
        },
        body: new Uint8Array([0x19, 0x00, 0xff, 0x04, 0x89]),
        payload: { kind: "binary", text: null, size_bytes: 5 },
    },
];

type Replay = { id: string; queuedAt: number };
type DemoSession = { expiresAt: number; replays: Map<string, Replay> };
const sessions = new Map<string, DemoSession>();
const maxSessions = 1000;
const maxReplays = 10;

function createReplaySession(
    id: string,
    expiresAt: number,
    now: number,
): DemoSession | undefined {
    for (const [key, session] of sessions)
        if (session.expiresAt <= now) sessions.delete(key);
    if (sessions.size >= maxSessions) return;
    const session = { expiresAt, replays: new Map<string, Replay>() };
    sessions.set(id, session);
    return session;
}

function simulatedAttempt(replay: Replay, now: number): Attempt {
    const started = replay.queuedAt + 250;
    const finished = replay.queuedAt + 1600;
    return {
        id: replay.id,
        event_id: fixtureId,
        trigger: "replay",
        destination_url: simulator.url,
        state:
            now < started ? "queued" : now < finished ? "sending" : "succeeded",
        queued_at: new Date(replay.queuedAt).toISOString(),
        started_at: now < started ? null : new Date(started).toISOString(),
        finished_at: now < finished ? null : new Date(finished).toISOString(),
        response_status: now < finished ? null : 204,
        error_kind: null,
    };
}

export function inspectDemo(
    route: NonNullable<ReturnType<typeof inspectionRoute>>,
    session: { id: string; expiresAt: number },
    method: string,
    data?: Record<string, unknown>,
): Response {
    const active = sessions.get(session.id);
    const now = Date.now();
    const attempts = [...(active?.replays.values() ?? [])]
        .reverse()
        .map((replay) => simulatedAttempt(replay, now));
    attempts.push(initial);
    const event = (entry: CapturedEvent) =>
        entry.id === fixtureId
            ? { ...entry, delivery_state: attempts[0].state }
            : entry;
    const sample = sampleEvents.find(({ event }) => event.id === route.id);
    switch (route.resource) {
        case "events":
            return json({
                next_before: null,
                events: sampleEvents.map(({ event: entry }) => {
                    const value = event(entry);
                    return {
                        id: value.id,
                        endpoint_id: value.endpoint_id,
                        method: value.method,
                        received_at: value.received_at,
                        request_path: value.request_path,
                        delivery_state: value.delivery_state,
                    };
                }),
            });
        case "event":
            return sample
                ? json(event(sample.event))
                : problem(404, "This event could not be found.");
        case "payload":
            return sample
                ? json(sample.payload)
                : problem(404, "This event could not be found.");
        case "body":
            return sample
                ? attachment(
                      sample.body as string | Uint8Array<ArrayBuffer>,
                      sample.event.id,
                  )
                : problem(404, "This event could not be found.");
        case "attempts":
            return sample
                ? json({
                      attempts: route.id === fixtureId ? attempts : [],
                      next_before: null,
                  })
                : problem(404, "This event could not be found.");
        case "notifications":
        case "notification-rules":
        case "create-notification-rule":
        case "update-notification-rule":
            return problem(404, "Phone notifications are unavailable.");
        case "destination":
            return method === "GET"
                ? json({
                      destination: route.id === endpointId ? simulator : null,
                  })
                : problem(
                      403,
                      "Destination editing is unavailable in the demo.",
                  );
        case "endpoints":
            return problem(
                403,
                "Endpoint provisioning is unavailable in the demo.",
            );
        case "environments":
        case "environment":
        case "installation":
        case "reissue-initial-invitation":
        case "recover-organization":
        case "organizations":
        case "members":
        case "audit":
        case "rotate-key":
        case "member-access":
        case "member-invitations":
        case "revoke-member-access":
        case "accept-invitation":
            return problem(
                403,
                "Environment settings are unavailable in the demo.",
            );
        case "replay": {
            if (!sample) return problem(404, "This event could not be found.");
            if (route.id !== fixtureId)
                return problem(
                    409,
                    "This event was captured without a destination.",
                );
            const writable =
                active ??
                createReplaySession(session.id, session.expiresAt, now);
            if (!writable)
                return problem(
                    503,
                    "The demo is at replay capacity. Try again in a few minutes.",
                );
            const key = String(data?.replay_key);
            const existing = writable.replays.get(key);
            if (existing)
                return json(
                    {
                        id: existing.id,
                        state: simulatedAttempt(existing, now).state,
                    },
                    202,
                );
            if (writable.replays.size >= maxReplays)
                return problem(
                    429,
                    "This demo session has reached its replay limit.",
                );
            const queued = { id: randomUUID(), queuedAt: now };
            writable.replays.set(key, queued);
            return json({ id: queued.id, state: "queued" }, 202);
        }
    }
}
