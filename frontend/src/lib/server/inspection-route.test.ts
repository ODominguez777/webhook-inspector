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
