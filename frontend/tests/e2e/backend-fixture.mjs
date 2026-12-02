import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const endpointId = "f12ee2a9-3c32-4148-8b60-bf92474d194f";
const eventId = "e2bc2e0d-b792-4140-a927-b81e76e8d7b7";
const oldId = "22ed86cb-f8be-4381-b4e1-37c192658bc8";
const failedId = "62ee64d0-2301-4a2a-9e38-f404f9798b6d";
const eventTime = "2026-10-02T15:13:24.360Z";
const payload = Buffer.from(
    ' { "branch": "stable", "count": 90071992547409931 }\n',
);
const headers = [
    { name: "x-test", value: "first", encoding: "text", redacted: false },
    { name: "x-test", value: "second", encoding: "text", redacted: false },
    { name: "x-test-bin", value: "gf8=", encoding: "base64", redacted: false },
    {
        name: "authorization",
        value: "[redacted]",
        encoding: "text",
        redacted: true,
    },
];
const endpoints = new Map([
    [
        endpointId,
        {
            id: endpointId,
            name: "Build notifications",
            ingest_key: "synthetic-ci-ingest-key",
        },
    ],
]);
const destinations = new Map([
    [endpointId, { url: "https://old.example.test/hook", enabled: true }],
]);
const attempts = new Map();

async function requestBody(request) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString());
}

function toAttempt({ id, url, queuedAt }) {
    const done = Date.now() >= queuedAt + 600;
    return {
        id,
        event_id: eventId,
        trigger: "replay",
        destination_url: url,
        state: done ? "succeeded" : "queued",
        queued_at: new Date(queuedAt).toISOString(),
        started_at: done ? new Date(queuedAt).toISOString() : null,
        finished_at: done ? new Date(queuedAt + 600).toISOString() : null,
        response_status: done ? 204 : null,
        error_kind: null,
    };
}

const historical = {
    id: failedId,
    event_id: eventId,
    trigger: "forward",
    destination_url: "https://old.example.test/hook",
    state: "unknown",
    queued_at: eventTime,
    started_at: eventTime,
    finished_at: eventTime,
    response_status: null,
    error_kind: "connection_interrupted",
};

createServer(async (request, response) => {
    const url = new URL(request.url, "http://fixture");
    const path = url.pathname;
    const method = request.method;
    function json(status, value) {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(value));
    }
    if (path === "/health") return json(200, { ok: true });
    if (request.headers.authorization !== `Bearer ${process.env.FIXTURE_TOKEN}`)
        return json(401, {});
    const replays = [...attempts.values()].reverse().map(toAttempt);
    const current = {
        id: eventId,
        endpoint_id: endpointId,
        method: "POST",
        received_at: eventTime,
        request_path: "/webhooks/[redacted]",
        delivery_state: replays[0]?.state ?? "unknown",
    };
    const older = {
        ...current,
        id: oldId,
        method: "GET",
        received_at: "2026-10-02T15:08:24.360Z",
        request_path: "/webhooks/[redacted]?source=test",
        delivery_state: "capture_only",
    };
    if (path === "/api/events" && method === "GET")
        return json(200, { events: [current, older] });
    if (path === `/api/events/${oldId}`)
        return json(200, { ...older, headers: [] });
    if (path === `/api/events/${oldId}/payload`)
        return json(200, { kind: "empty", text: null, size_bytes: 0 });
    if (path === `/api/events/${oldId}/attempts`)
        return json(200, { attempts: [], next_before: null });
    if (path === `/api/events/${eventId}`)
        return json(200, { ...current, headers });
    if (path === `/api/events/${eventId}/payload`)
        return json(200, {
            kind: "text",
            text: payload.toString(),
            size_bytes: payload.length,
        });
    if (path === `/api/events/${eventId}/body`) {
        response.writeHead(200, { "Content-Type": "application/octet-stream" });
        return response.end(payload);
    }
    if (path === `/api/events/${eventId}/attempts`) {
        const before = url.searchParams.get("before");
        if (before && before !== failedId) return json(400, {});
        return before
            ? json(200, {
                  attempts: [
                      {
                          ...historical,
                          id: oldId,
                          queued_at: older.received_at,
                          state: "failed",
                          response_status: 503,
                          error_kind: null,
                      },
                  ],
                  next_before: null,
              })
            : json(200, {
                  attempts: [...replays, historical],
                  next_before: failedId,
              });
    }
    if (method === "POST" && path === `/api/events/${eventId}/replay`) {
        const { replay_key: key } = await requestBody(request);
        const previous = attempts.get(key);
        if (previous) {
            const { id, state } = toAttempt(previous);
            return json(202, { id, state });
        }
        const destination = destinations.get(endpointId);
        if (!destination?.enabled) return json(409, {});
        const entry = {
            id: randomUUID(),
            url: destination.url,
            queuedAt: Date.now(),
        };
        attempts.set(key, entry);
        return json(202, { id: entry.id, state: "queued" });
    }
    if (path === "/api/endpoints") {
        if (method === "GET")
            return json(200, { endpoints: [...endpoints.values()] });
        if (method === "POST") {
            const { name } = await requestBody(request);
            const endpoint = {
                id: randomUUID(),
                name,
                ingest_key: `synthetic-${randomUUID()}`,
            };
            endpoints.set(endpoint.id, endpoint);
            return json(201, endpoint);
        }
    }
    const match = /^\/api\/endpoints\/([^/]+)\/destination$/.exec(path);
    if (match && endpoints.has(match[1])) {
        if (method === "GET")
            return json(200, {
                destination: destinations.get(match[1]) ?? null,
            });
        if (method === "PUT") {
            const destination = await requestBody(request);
            destinations.set(match[1], destination);
            return json(200, { destination });
        }
    }
    return json(404, {});
}).listen(Number(process.env.FIXTURE_PORT), "127.0.0.1");
