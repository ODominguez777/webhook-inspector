import { afterEach, expect, it, vi } from "vitest";
import {
    inspectionRoute,
    mutationBody,
    proxyInspection,
} from "./inspection-route";

const organization = "3e97eede-6564-4a7f-8d82-dbbdd53e9c79";
const member = "d184ad63-b49e-4399-a31a-36983b6dba0b";
const environment = "6a2f30cf-cee3-422d-b879-1ac9b25ae311";
const path = ["organizations", organization, "members", member];

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

function permissions(role: string, scopes: string[]) {
    return new Request(`http://localhost/api/${path.join("/")}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            role,
            environment_ids: scopes,
            send_email: true,
            email: "other@example.test",
        }),
    });
}

it("forwards only access fields for the member PUT route", async () => {
    const route = inspectionRoute(path, "PUT");
    expect(route).not.toBeNull();
    if (!route) throw new Error("Missing member access route");
    expect(inspectionRoute(path, "POST")).toBeNull();
    expect(inspectionRoute([...path.slice(0, 3), "member"], "PUT")).toBeNull();
    await expect(
        mutationBody(permissions("maintainer", [environment]), route),
    ).resolves.toEqual({ role: "maintainer", environment_ids: [environment] });
    await expect(
        mutationBody(permissions("administrator", []), route),
    ).resolves.toEqual({ role: "administrator", environment_ids: [] });
    for (const request of [
        permissions("developer", []),
        permissions("administrator", [environment]),
        permissions("developer", ["invalid"]),
    ]) {
        await expect(mutationBody(request, route)).rejects.toThrow();
    }
});

it("validates and forwards organization and project history filters", async () => {
    vi.stubEnv("BACKEND_URL", "http://fixture");
    vi.stubEnv("OPERATOR_API_TOKEN", "fixture-token");
    const requests: URL[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
        requests.push(url);
        return Response.json({ events: [] });
    });
    const route = inspectionRoute(["events"], "GET");
    if (!route) throw new Error("Missing events route");
    const response = await proxyInspection(
        new Request(
            `http://localhost/api/events?organization_id=${organization}&project_id=${member}&environment_id=${environment}`,
        ),
        route,
    );
    expect(response.status).toBe(200);
    expect(requests[0].searchParams.get("organization_id")).toBe(organization);
    expect(requests[0].searchParams.get("project_id")).toBe(member);
    expect(requests[0].searchParams.get("environment_id")).toBe(environment);
    expect(
        (
            await proxyInspection(
                new Request("http://localhost/api/events?project_id=bad"),
                route,
            )
        ).status,
    ).toBe(400);
    expect(
        (
            await proxyInspection(
                new Request("http://localhost/api/events?organization_id=bad"),
                route,
            )
        ).status,
    ).toBe(400);
    expect(requests).toHaveLength(1);
});

it("allows only GET and validated notification actions at the personal settings path", async () => {
    const path = ["notifications"];
    expect(inspectionRoute(path, "GET")).toMatchObject({
        resource: "notifications",
    });
    expect(inspectionRoute(path, "PUT")).toBeNull();
    expect(inspectionRoute([...path, "anything"], "POST")).toBeNull();
    const route = inspectionRoute(path, "POST");
    if (!route) throw new Error("Missing notifications route");

    function submit(data: unknown) {
        return mutationBody(
            new Request("http://localhost/api/notifications", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(data),
            }),
            route!,
        );
    }

    await expect(
        submit({ action: "create", topic: "other", user_id: member }),
    ).resolves.toEqual({ action: "create" });
    await expect(
        submit({ action: "confirm", code: "a1B2c3D4" }),
    ).resolves.toEqual({ action: "confirm", code: "a1B2c3D4" });
    await expect(submit({ action: "save", events: [] })).resolves.toEqual({
        action: "save",
        events: [],
    });
    await expect(
        submit({
            action: "save",
            events: ["github_pr_opened", "gitlab_mr_merged"],
        }),
    ).resolves.toEqual({
        action: "save",
        events: ["github_pr_opened", "gitlab_mr_merged"],
    });
    for (const body of [
        { action: "confirm", code: "not-hex!" },
        { action: "save", events: ["other"] },
        { action: "save", events: ["github_pr_opened", "github_pr_opened"] },
        { action: "unknown" },
    ]) {
        await expect(submit(body)).rejects.toThrow();
    }
});

it("preserves the notification upstream failure status without exposing the response body", async () => {
    vi.stubEnv("BACKEND_URL", "http://fixture");
    vi.stubEnv("OPERATOR_API_TOKEN", "fixture-token");
    vi.stubGlobal("fetch", async () =>
        Response.json({ message: "private detail" }, { status: 503 }),
    );
    const route = inspectionRoute(["notifications"], "POST");
    if (!route) throw new Error("Missing notifications route");
    const response = await proxyInspection(
        { method: "POST", url: "http://localhost/api/notifications" },
        route,
        { action: "send_code" },
        "fixture-session",
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
        message: "ntfy could not send the pairing code. Try again.",
    });
});
