import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const endpointId = "f12ee2a9-3c32-4148-8b60-bf92474d194f";
const eventId = "e2bc2e0d-b792-4140-a927-b81e76e8d7b7";
const oldId = "22ed86cb-f8be-4381-b4e1-37c192658bc8";
const failedId = "62ee64d0-2301-4a2a-9e38-f404f9798b6d";
const archiveEndpointId = "a57766d5-0b32-4e29-bf0c-793533f774b8";
const archiveEventId = "74a54a18-117f-4435-997e-d982c9f9dbe7";
const defaultEnvironment = {
    id: "0996c07e-9571-439c-a6f2-f55b0a39e111",
    name: "Unassigned",
    project_id: "aa670a21-8a2d-444f-8b2e-ca59c8ba4155",
    project_name: "Default application",
    organization_id: "64ac2c16-7e83-4710-a3fe-12423b2719e8",
    organization_name: "Default organization",
};
const archiveEnvironment = {
    ...defaultEnvironment,
    id: "1efb03f2-930d-430d-9420-656b37e0fa57",
    name: "Archive",
};
const environments = new Map([
    [defaultEnvironment.id, defaultEnvironment],
    [archiveEnvironment.id, archiveEnvironment],
]);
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
            environment_id: defaultEnvironment.id,
        },
    ],
]);
for (let index = 1; index < 100; index += 1) {
    const id = randomUUID();
    endpoints.set(id, {
        id,
        name: `Fixture endpoint ${index}`,
        ingest_key: `synthetic-page-${index}`,
        environment_id: defaultEnvironment.id,
    });
}
endpoints.set(archiveEndpointId, {
    id: archiveEndpointId,
    name: "Build notifications",
    ingest_key: "synthetic-archive-ingest-key",
    environment_id: archiveEnvironment.id,
});
const destinations = new Map([
    [endpointId, { url: "https://old.example.test/hook", enabled: true }],
]);
const attempts = new Map();
let extraEvents = [];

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
    if (path === "/test/events" && method === "PUT") {
        const { count } = await requestBody(request);
        extraEvents = Array.from({ length: count }, (_, index) => ({
            id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
            endpoint_id: archiveEndpointId,
            method: "PUT",
            received_at: new Date(
                Date.UTC(2026, 9, 4, 15, index),
            ).toISOString(),
            request_path: "/webhooks/[redacted]",
            delivery_state: "capture_only",
        }));
        return json(200, { endpoint_id: archiveEndpointId });
    }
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
    const environmentId = url.searchParams.get("environment_id");
    if (path === "/api/events" && method === "GET") {
        const organizationId = url.searchParams.get("organization_id");
        const projectId = url.searchParams.get("project_id");
        const endpoint = url.searchParams.get("endpoint_id");
        const from = url.searchParams.get("received_from");
        const until = url.searchParams.get("received_before");
        const cursor = url.searchParams.get("before");
        const rows = [...extraEvents, current, older]
            .filter(({ endpoint_id: id, received_at }) => {
                const environment = environments.get(
                    endpoints.get(id).environment_id,
                );
                return (
                    (!organizationId ||
                        environment.organization_id === organizationId) &&
                    (!projectId || environment.project_id === projectId) &&
                    (!environmentId || environment.id === environmentId) &&
                    (!endpoint || id === endpoint) &&
                    (!from || Date.parse(received_at) >= Date.parse(from)) &&
                    (!until || Date.parse(received_at) < Date.parse(until))
                );
            })
            .sort(
                (left, right) =>
                    right.received_at.localeCompare(left.received_at) ||
                    right.id.localeCompare(left.id),
            );
        const start = cursor
            ? rows.findIndex(
                  ({ id }) =>
                      id === Buffer.from(cursor, "base64url").toString("utf8"),
              ) + 1
            : 0;
        const events = rows.slice(start, start + 50);
        return json(200, {
            events,
            next_before:
                start + 50 < rows.length
                    ? Buffer.from(events.at(-1).id).toString("base64url")
                    : null,
        });
    }
    if (path === `/api/events/${oldId}`)
        return json(200, { ...older, headers: [] });
    if (
        path === `/api/events/${oldId}/payload` ||
        path === `/api/events/${archiveEventId}/payload`
    )
        return json(200, { kind: "empty", text: null, size_bytes: 0 });
    if (
        path === `/api/events/${oldId}/attempts` ||
        path === `/api/events/${archiveEventId}/attempts`
    )
        return json(200, { attempts: [], next_before: null });
    if (path === `/api/events/${archiveEventId}`)
        return json(200, {
            ...older,
            id: archiveEventId,
            endpoint_id: archiveEndpointId,
            headers: [],
        });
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
    const after = url.searchParams.get("after");
    if (path === "/api/environments") {
        const all = [...environments.values()];
        if (method === "GET") {
            const start = after
                ? all.findIndex(({ id }) => id === after) + 1
                : 0;
            const page = all.slice(start, start + 1);
            return json(200, {
                environments: page,
                next_after: start + 1 < all.length ? page[0].id : null,
            });
        }
        if (method === "POST") {
            const { organization_name, project_name, name } =
                await requestBody(request);
            const company = all.find(
                (entry) => entry.organization_name === organization_name,
            );
            const app = all.filter(
                (entry) =>
                    entry.organization_name === organization_name &&
                    entry.project_name === project_name,
            );
            const known = app.find((entry) => entry.name === name);
            if (known) return json(200, known);
            const environment = {
                id: randomUUID(),
                name,
                project_id: app[0]?.project_id ?? randomUUID(),
                project_name,
                organization_id: company?.organization_id ?? randomUUID(),
                organization_name,
            };
            environments.set(environment.id, environment);
            return json(200, environment);
        }
    }
    if (path === "/api/endpoints") {
        if (method === "GET") {
            const matching = [...endpoints.values()].filter(
                (endpoint) =>
                    !environmentId || endpoint.environment_id === environmentId,
            );
            const start = after
                ? matching.findIndex(({ id }) => id === after) + 1
                : 0;
            return json(200, { endpoints: matching.slice(start, start + 100) });
        }
        if (method === "POST") {
            const { name, environment_id = defaultEnvironment.id } =
                await requestBody(request);
            if (!environments.has(environment_id)) return json(404, {});
            const endpoint = {
                id: randomUUID(),
                name,
                ingest_key: `synthetic-${randomUUID()}`,
                environment_id,
            };
            endpoints.set(endpoint.id, endpoint);
            return json(201, endpoint);
        }
    }
    const assignment = /^\/api\/endpoints\/([^/]+)\/environment$/.exec(path);
    if (assignment && method === "PUT") {
        const endpoint = endpoints.get(assignment[1]);
        const { environment_id } = await requestBody(request);
        if (!endpoint || !environments.has(environment_id))
            return json(404, {});
        endpoint.environment_id = environment_id;
        response.writeHead(204);
        return response.end();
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
