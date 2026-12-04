import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST } from "./route";

const ingestKey = "a".repeat(64);
const path = `/webhooks/${ingestKey}`;
const signature = `sha256=${"b".repeat(64)}`;
const maxBytes = 2 * 1024 * 1024;
let backend: Server;
let calls: number;
let upstreamStatus: number;
let capture: unknown;

beforeEach(async () => {
    calls = 0;
    upstreamStatus = 202;
    capture = undefined;
    backend = createServer(async (request, response) => {
        calls++;
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        capture = {
            path: request.url,
            method: request.method,
            headers: request.headers,
            body: Buffer.concat(chunks),
        };
        response.writeHead(upstreamStatus, {
            "Set-Cookie": "private=upstream",
            Location: "/api/events",
        });
        response.end("internal response");
    }).listen(0, "127.0.0.1");
    await once(backend, "listening");
    const address = backend.address();
    if (!address || typeof address === "string") throw new Error("No port");
    vi.stubEnv("BACKEND_URL", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("APP_MODE", "operator");
    vi.stubEnv("WEBHOOK_INGRESS_PROXY_ENABLED", "true");
});

afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => backend.close(() => resolve()));
});

function relay(init: RequestInit = {}, key = ingestKey) {
    return POST(
        new Request(
            `https://inspector.test${path}?next=https://elsewhere.test`,
            {
                method: "POST",
                body: "{}",
                headers: { "X-Hub-Signature-256": signature },
                ...init,
            },
        ),
        { params: Promise.resolve({ ingestKey: key }) },
    );
}

test("relays the original bytes and GitHub headers to the private capture path", async () => {
    const body = '{\r\n  "message": "mañana"\n}\n';
    const response = await relay({
        body,
        headers: {
            "Content-Type": "application/json",
            "User-Agent": "GitHub-Hookshot/fixture",
            "X-GitHub-Delivery": "fixture-id",
            "X-GitHub-Event": "ping",
            "X-GitHub-Hook-ID": "1234",
            "X-Hub-Signature-256": signature,
            Authorization: "Bearer fixture",
            Cookie: "session=fixture",
            "X-Forwarded-Host": "elsewhere.test",
        },
    });

    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(capture).toMatchObject({
        path,
        method: "POST",
        body: Buffer.from(body),
        headers: {
            "content-type": "application/json",
            "user-agent": "GitHub-Hookshot/fixture",
            "x-github-delivery": "fixture-id",
            "x-github-event": "ping",
            "x-github-hook-id": "1234",
            "x-hub-signature-256": signature,
        },
    });
    expect(capture).not.toHaveProperty("headers.authorization");
    expect(capture).not.toHaveProperty("headers.cookie");
    expect(capture).not.toHaveProperty("headers.x-forwarded-host");
});

test.each(["demo", "disabled"])("returns 404 when %s", async (mode) => {
    if (mode === "demo") vi.stubEnv("APP_MODE", "demo");
    else vi.stubEnv("WEBHOOK_INGRESS_PROXY_ENABLED", undefined);
    expect((await relay()).status).toBe(404);
    expect(calls).toBe(0);
});

test.each(["../api/events", `${ingestKey}\n`, ingestKey.toUpperCase()])(
    "rejects malformed ingest keys",
    async (key) => {
        expect((await relay({}, key)).status).toBe(404);
        expect(calls).toBe(0);
    },
);

test.each(["", `${signature}, ${signature}`])(
    "rejects missing or combined signature headers",
    async (value) => {
        const headers = new Headers();
        if (value) headers.set("X-Hub-Signature-256", value);
        expect((await relay({ headers })).status).toBe(403);
        expect(calls).toBe(0);
    },
);

test("enforces the body limit without trusting Content-Length", async () => {
    const body = new Uint8Array(maxBytes);
    expect((await relay({ body })).status).toBe(202);
    expect((await relay({ body: new Uint8Array(maxBytes + 1) })).status).toBe(
        413,
    );
    expect(calls).toBe(1);
});

test.each([403, 404, 413, 500])(
    "returns an empty response for Axum status %s",
    async (status) => {
        upstreamStatus = status;
        const response = await relay();
        expect(response.status).toBe(status);
        expect(await response.text()).toBe("");
    },
);

test("does not follow redirects from the backend", async () => {
    upstreamStatus = 307;
    const response = await relay();
    expect(response.status).toBe(502);
    expect(response.headers.get("location")).toBeNull();
    expect(calls).toBe(1);
});
