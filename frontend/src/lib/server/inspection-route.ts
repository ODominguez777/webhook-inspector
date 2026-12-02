import "server-only";
import { uuidPattern } from "@/lib/contracts";
import { attachment, empty, field, problem, readJson } from "./http";

type InspectionRoute = {
    path: string;
    resource:
        | "events"
        | "event"
        | "payload"
        | "body"
        | "attempts"
        | "replay"
        | "endpoints"
        | "environments"
        | "environment"
        | "destination";
    id?: string;
};

export function inspectionRoute(
    segments: string[],
    method: string,
): InspectionRoute | null {
    const [collection, id, action] = segments;
    const path = `/api/${segments.join("/")}`;
    if (segments.length === 1) {
        if (collection === "events" && method === "GET")
            return { path, resource: "events" };
        if (method === "GET" || method === "POST") {
            if (collection === "endpoints" || collection === "environments")
                return { path, resource: collection };
        }
    }
    if (!uuidPattern.test(id)) return null;
    if (collection === "events") {
        if (segments.length === 2 && method === "GET")
            return { path, resource: "event", id };
        if (segments.length === 3) {
            if (
                method === "GET" &&
                ["payload", "body", "attempts"].includes(action)
            ) {
                return {
                    path,
                    resource: action as "payload" | "body" | "attempts",
                    id,
                };
            }
            if (method === "POST" && action === "replay")
                return { path, resource: "replay", id };
        }
    }
    if (collection === "endpoints" && segments.length === 3) {
        if (action === "destination" && (method === "GET" || method === "PUT"))
            return { path, resource: "destination", id };
        if (action === "environment" && method === "PUT")
            return { path, resource: "environment", id };
    }
    return null;
}

export async function mutationBody(
    request: Request,
    route: InspectionRoute,
): Promise<Record<string, unknown> | undefined> {
    if (request.method === "GET") return;
    const data = await readJson(request);
    if (route.resource === "replay") {
        const key = field(data, "replay_key");
        if (typeof key === "string" && uuidPattern.test(key))
            return { replay_key: key };
    }
    if (route.resource === "endpoints") {
        const name = field(data, "name");
        const environmentId = field(data, "environment_id");
        if (typeof name === "string" && name.trim()) {
            if (environmentId === undefined) return { name: name.trim() };
            if (
                typeof environmentId === "string" &&
                uuidPattern.test(environmentId)
            )
                return { name: name.trim(), environment_id: environmentId };
        }
    }
    if (route.resource === "environments") {
        const organizationName = field(data, "organization_name");
        const projectName = field(data, "project_name");
        const name = field(data, "name");
        if (
            typeof organizationName === "string" &&
            organizationName.trim() &&
            typeof projectName === "string" &&
            projectName.trim() &&
            typeof name === "string" &&
            name.trim()
        )
            return {
                organization_name: organizationName.trim(),
                project_name: projectName.trim(),
                name: name.trim(),
            };
    }
    if (route.resource === "environment") {
        const environmentId = field(data, "environment_id");
        if (
            typeof environmentId === "string" &&
            uuidPattern.test(environmentId)
        )
            return { environment_id: environmentId };
    }
    if (route.resource === "destination") {
        const url = field(data, "url");
        const enabled = field(data, "enabled");
        if (typeof url === "string" && typeof enabled === "boolean")
            return { url, enabled };
    }
    throw new Error("Invalid inspection request");
}

const backendErrors: Record<number, string> = {
    401: "Your session has expired. Open the inspector again.",
    403: "Your membership or authentication level does not allow access.",
    400: "Check the submitted fields and try again.",
    404: "This item could not be found.",
    409: "The endpoint must have forwarding enabled before a new replay can be queued.",
    413: "The request exceeds the size limit.",
    415: "The server does not accept this request format.",
    422: "The destination or submitted settings are invalid or blocked.",
    429: "Too many requests. Try again shortly.",
};

export async function proxyInspection(
    request: Request,
    route: InspectionRoute,
    data?: Record<string, unknown>,
    accessToken?: string,
): Promise<Response> {
    const base = process.env.BACKEND_URL;
    const token = process.env.OPERATOR_API_TOKEN;
    if (!base || !token)
        return problem(503, "The inspector backend is not configured.");
    try {
        const url = new URL(route.path, base);
        if (request.method === "GET") {
            const params = new URL(request.url).searchParams;
            const cursorKey =
                route.resource === "attempts" ? "before" : "after";
            if (
                route.resource === "attempts" ||
                route.resource === "endpoints" ||
                route.resource === "environments"
            ) {
                const cursor = params.get(cursorKey);
                if (cursor !== null) {
                    if (!uuidPattern.test(cursor))
                        return problem(400, "This page cursor is invalid.");
                    url.searchParams.set(cursorKey, cursor);
                }
            }
            if (route.resource === "events" || route.resource === "endpoints") {
                const environmentId = params.get("environment_id");
                if (environmentId !== null) {
                    if (!uuidPattern.test(environmentId))
                        return problem(400, "This environment is invalid.");
                    url.searchParams.set("environment_id", environmentId);
                }
            }
        }
        const upstream = await fetch(url, {
            method: request.method,
            headers: {
                Authorization: `Bearer ${token}`,
                ...(accessToken ? { "X-Inspector-Session": accessToken } : {}),
                "Accept-Encoding": "identity",
                ...(data ? { "Content-Type": "application/json" } : {}),
            },
            body: data ? JSON.stringify(data) : undefined,
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(10_000),
        });
        if (!upstream.ok) {
            await upstream.body?.cancel();
            const message = backendErrors[upstream.status];
            return message
                ? problem(upstream.status, message)
                : problem(
                      502,
                      "The inspector backend could not complete the request.",
                  );
        }
        if (route.resource === "body" && route.id)
            return attachment(upstream.body, route.id);
        if (upstream.status === 204) return empty();
        return new Response(upstream.body, {
            status: upstream.status,
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            },
        });
    } catch {
        return problem(502, "The inspector backend could not be reached.");
    }
}
