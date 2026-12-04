import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST, PUT } from "./route";

const accessToken = vi.hoisted(() =>
    vi.fn<() => Promise<string | undefined>>(),
);

vi.mock("@/lib/server/github-auth", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/server/github-auth")>()),
    operatorAccessToken: accessToken,
}));

const context = { params: Promise.resolve({ resource: ["notifications"] }) };
const origin = "http://inspector.example.test";
const url = `${origin}/api/notifications`;
const id = "f2c25abd-872f-4b62-93a5-fa145190b4c1";
const ruleList = ["notifications", "rules"];
const ruleCreate = ["events", id, "notification-rules"];
const ruleUpdate = [...ruleList, id];

function ruleRequest(
    method: "GET" | "POST" | "PUT",
    resource: string[],
    body?: unknown,
    headers?: HeadersInit,
) {
    const requestHeaders = new Headers(headers);
    if (body !== undefined)
        requestHeaders.set("content-type", "application/json");
    return { GET, POST, PUT }[method](
        new NextRequest(`${origin}/api/${resource.join("/")}`, {
            method,
            headers: requestHeaders,
            body: body === undefined ? undefined : JSON.stringify(body),
        }),
        { params: Promise.resolve({ resource }) },
    );
}

beforeEach(() => {
    vi.stubEnv("APP_MODE", "operator");
    vi.stubEnv("OPERATOR_AUTH", "supabase");
    vi.stubEnv("SUPABASE_NTFY_ENABLED", "true");
    vi.stubEnv("APP_ORIGIN", origin);
    accessToken.mockReset();
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

it.each([
    ["SUPABASE_NTFY_ENABLED", "false"],
    ["OPERATOR_AUTH", "password"],
    ["APP_MODE", "demo"],
])("hides phone notifications with %s=%s", async (variable, value) => {
    vi.stubEnv(variable, value);
    expect((await GET(new NextRequest(url), context)).status).toBe(404);
    expect((await ruleRequest("GET", ruleList)).status).toBe(404);
    expect((await ruleRequest("POST", ruleCreate)).status).toBe(404);
    expect((await ruleRequest("PUT", ruleUpdate)).status).toBe(404);
    expect(accessToken).not.toHaveBeenCalled();
});

it("proxies only authenticated, same-origin rule requests and strips untrusted fields", async () => {
    expect((await ruleRequest("GET", ruleList)).status).toBe(401);
    accessToken.mockResolvedValue("inspector-session");
    vi.stubEnv("BACKEND_URL", "http://backend.example.test");
    vi.stubEnv("OPERATOR_API_TOKEN", "backend-token");
    const details = {
        path: ["records", "0", "precise.key"],
        expected: null,
        message: "  Hi {{test}}  ",
    };
    const stored = [
        { id, endpoint_name: "Example", ...details, enabled: true },
    ];
    const forward = vi.fn(async (url: URL, options?: RequestInit) => {
        expect(new Headers(options?.headers).get("X-Inspector-Session")).toBe(
            "inspector-session",
        );
        if (url.pathname === "/api/notifications/rules")
            return Response.json(stored);
        if (url.pathname === `/api/notifications/rules/${id}`) {
            expect(options?.body).toBe('{"enabled":false}');
            return new Response(null, { status: 204 });
        }
        expect(url.pathname).toBe(`/api/events/${id}/notification-rules`);
        expect(JSON.parse(options?.body as string)).toEqual({
            ...details,
            message: "Hi {{test}}",
        });
        return Response.json({ id }, { status: 201 });
    });
    vi.stubGlobal("fetch", forward);
    const same = { origin };
    const other = { origin: "http://elsewhere.example.test" };
    expect(
        (
            await ruleRequest("GET", ruleList, undefined, {
                "Sec-Fetch-Site": "same-site",
            })
        ).status,
    ).toBe(403);
    expect((await ruleRequest("POST", ruleCreate, details, other)).status).toBe(
        403,
    );
    expect(
        (await ruleRequest("PUT", ruleUpdate, { enabled: true }, other)).status,
    ).toBe(403);
    expect((await ruleRequest("POST", ruleList, details, same)).status).toBe(
        404,
    );
    expect(
        (
            await ruleRequest(
                "PUT",
                [...ruleList, "wrong"],
                { enabled: true },
                same,
            )
        ).status,
    ).toBe(404);
    expect(
        (
            await ruleRequest(
                "POST",
                ruleCreate,
                { ...details, path: [""] },
                same,
            )
        ).status,
    ).toBe(400);
    expect(
        (
            await ruleRequest(
                "POST",
                ruleCreate,
                { ...details, expected: {} },
                same,
            )
        ).status,
    ).toBe(400);
    expect(
        (
            await ruleRequest(
                "POST",
                ruleCreate,
                { ...details, message: "🔥".repeat(201) },
                same,
            )
        ).status,
    ).toBe(400);
    expect(
        (await ruleRequest("PUT", ruleUpdate, { enabled: "yes" }, same)).status,
    ).toBe(400);
    const created = await ruleRequest(
        "POST",
        ruleCreate,
        { ...details, user_id: "other" },
        same,
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const listed = await ruleRequest("GET", ruleList);
    expect(await listed.json()).toEqual(stored);
    expect(
        (
            await ruleRequest(
                "PUT",
                ruleUpdate,
                { enabled: false, owner: "other" },
                same,
            )
        ).status,
    ).toBe(204);
    expect(forward).toHaveBeenCalledTimes(3);
});

it("requires a Supabase session and same-origin writes before forwarding notifications", async () => {
    expect((await GET(new NextRequest(url), context)).status).toBe(401);
    accessToken.mockResolvedValue("inspector-session");
    vi.stubEnv("BACKEND_URL", "http://backend.example.test");
    vi.stubEnv("OPERATOR_API_TOKEN", "backend-token");
    const settings = {
        server: "https://ntfy.sh",
        topic: null,
        paired: false,
        events: [],
    };
    const forward = vi.fn(async (url: URL, options?: RequestInit) => {
        expect(url.pathname).toBe("/api/notifications");
        expect(new Headers(options?.headers).get("X-Inspector-Session")).toBe(
            "inspector-session",
        );
        expect(options?.body).toBe('{"action":"disconnect"}');
        return Response.json(settings);
    });
    vi.stubGlobal("fetch", forward);

    function disconnect(requestOrigin: string) {
        return POST(
            new NextRequest(url, {
                method: "POST",
                headers: {
                    Origin: requestOrigin,
                    "Content-Type": "application/json",
                },
                body: '{"action":"disconnect"}',
            }),
            context,
        );
    }

    expect((await disconnect("https://other.example.test")).status).toBe(403);
    const response = await disconnect(origin);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(settings);
    expect(forward).toHaveBeenCalledOnce();
});
