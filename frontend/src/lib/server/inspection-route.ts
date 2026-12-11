import "server-only";
import { uuidPattern } from "@/lib/contracts";
import {
    isNotificationRuleMessage,
    isNotificationRuleScalar,
    isNotificationRuleSegment,
    notificationEvents,
    pairingCodePattern,
} from "@/lib/notifications";
import { recoveryReasons } from "@/lib/recovery-reasons";
import { attachment, empty, field, problem, readJson } from "./http";
import { invitationTokenPattern } from "./invitation";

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
        | "rotate-key"
        | "environments"
        | "environment"
        | "installation"
        | "reissue-initial-invitation"
        | "recover-organization"
        | "organizations"
        | "members"
        | "audit"
        | "member-access"
        | "member-invitations"
        | "revoke-member-access"
        | "accept-invitation"
        | "notifications"
        | "notification-rules"
        | "create-notification-rule"
        | "update-notification-rule"
        | "destination";
    id?: string;
};

export function inspectionRoute(
    segments: string[],
    method: string,
): InspectionRoute | null {
    const [collection, id, action, target, operation] = segments;
    const path = `/api/${segments.join("/")}`;
    if (segments.length === 1) {
        if (collection === "installation" && method === "GET")
            return { path, resource: "installation" };
        if (collection === "organizations" && method === "POST")
            return { path, resource: "organizations" };
        if (collection === "events" && method === "GET")
            return { path, resource: "events" };
        if (method === "GET" || method === "POST") {
            if (
                collection === "endpoints" ||
                collection === "environments" ||
                collection === "notifications"
            )
                return { path, resource: collection };
        }
    }
    if (
        segments.length === 2 &&
        collection === "installation" &&
        id === "organizations" &&
        method === "GET"
    )
        return { path, resource: "installation" };
    if (
        segments.length === 2 &&
        collection === "installation" &&
        id === "reissue-initial-invitation" &&
        method === "POST"
    )
        return { path, resource: "reissue-initial-invitation" };
    if (
        segments.length === 2 &&
        collection === "installation" &&
        id === "recover-organization" &&
        method === "POST"
    )
        return { path, resource: "recover-organization" };
    if (
        segments.length === 2 &&
        collection === "invitations" &&
        id === "accept" &&
        method === "POST"
    )
        return { path, resource: "accept-invitation" };
    if (collection === "notifications" && id === "rules") {
        if (segments.length === 2 && method === "GET")
            return { path, resource: "notification-rules" };
        if (
            segments.length === 3 &&
            method === "PUT" &&
            uuidPattern.test(action)
        )
            return { path, resource: "update-notification-rule" };
    }
    if (!uuidPattern.test(id)) return null;
    if (collection === "organizations") {
        if (segments.length === 3) {
            if (action === "members" && method === "GET")
                return { path, resource: "members" };
            if (action === "audit" && method === "GET")
                return { path, resource: "audit" };
            if (action === "invitations" && method === "POST")
                return { path, resource: "member-invitations" };
        }
        if (
            segments.length === 4 &&
            action === "members" &&
            uuidPattern.test(target) &&
            method === "PUT"
        )
            return { path, resource: "member-access" };
        if (
            segments.length === 5 &&
            (action === "members" || action === "invitations") &&
            uuidPattern.test(target) &&
            operation === "revoke" &&
            method === "POST"
        )
            return { path, resource: "revoke-member-access" };
    }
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
            if (method === "POST" && action === "notification-rules")
                return { path, resource: "create-notification-rule", id };
        }
    }
    if (collection === "endpoints" && segments.length === 3) {
        if (action === "destination" && (method === "GET" || method === "PUT"))
            return { path, resource: "destination", id };
        if (action === "environment" && method === "PUT")
            return { path, resource: "environment", id };
        if (action === "rotate-key" && method === "POST")
            return { path, resource: "rotate-key", id };
    }
    return null;
}

export async function mutationBody(
    request: Request,
    route: InspectionRoute,
): Promise<Record<string, unknown> | undefined> {
    if (request.method === "GET" || route.resource === "revoke-member-access")
        return;
    const data = await readJson(request);
    if (route.resource === "notifications") {
        const action = field(data, "action");
        if (
            action === "create" ||
            action === "send_code" ||
            action === "disconnect"
        )
            return { action };
        if (action === "confirm") {
            const code = field(data, "code");
            if (typeof code === "string" && pairingCodePattern.test(code))
                return { action, code };
        }
        if (action === "save") {
            const events = field(data, "events");
            if (
                Array.isArray(events) &&
                events.length <= notificationEvents.length &&
                new Set(events).size === events.length &&
                events.every((event) =>
                    notificationEvents.some(([key]) => key === event),
                )
            )
                return { action, events };
        }
        throw new Error("Invalid notification request");
    }
    if (route.resource === "create-notification-rule") {
        const path = field(data, "path");
        const expected = field(data, "expected");
        const message = field(data, "message");
        if (
            Array.isArray(path) &&
            path.length >= 1 &&
            path.length <= 8 &&
            path.every(isNotificationRuleSegment) &&
            isNotificationRuleScalar(expected) &&
            typeof message === "string" &&
            isNotificationRuleMessage(message.trim())
        )
            return { path, expected, message: message.trim() };
    }
    if (route.resource === "update-notification-rule") {
        const enabled = field(data, "enabled");
        if (typeof enabled === "boolean") return { enabled };
    }
    if (route.resource === "rotate-key") {
        const key = field(data, "current_key");
        if (typeof key === "string" && key.length > 0 && key.length <= 1024)
            return { current_key: key };
    }
    const sendEmail = field(data, "send_email") === true;
    if (
        route.resource === "member-invitations" ||
        route.resource === "member-access"
    ) {
        const role = field(data, "role");
        const environmentIds = field(data, "environment_ids");
        if (
            (role === "administrator" ||
                role === "maintainer" ||
                role === "developer") &&
            Array.isArray(environmentIds) &&
            environmentIds.length <= 50 &&
            (role === "administrator"
                ? environmentIds.length === 0
                : environmentIds.length > 0) &&
            environmentIds.every(
                (id) => typeof id === "string" && uuidPattern.test(id),
            )
        ) {
            const access = { role, environment_ids: environmentIds };
            if (route.resource === "member-access") return access;
            const email = field(data, "email");
            if (typeof email === "string" && email.trim())
                return {
                    ...access,
                    email: email.trim(),
                    ...(sendEmail && { send_email: true }),
                };
        }
    }
    if (
        route.resource === "organizations" ||
        route.resource === "reissue-initial-invitation" ||
        route.resource === "recover-organization"
    ) {
        const name = field(data, "name");
        const email = field(data, "email");
        if (
            typeof name === "string" &&
            name.trim() &&
            typeof email === "string" &&
            email.trim()
        ) {
            if (route.resource === "recover-organization") {
                const reason = field(data, "reason");
                if (
                    typeof reason !== "string" ||
                    !Object.hasOwn(recoveryReasons, reason) ||
                    field(data, "representative_authorized") !== true
                )
                    throw new Error("Invalid recovery request");
                return {
                    name: name.trim(),
                    email: email.trim(),
                    reason,
                    representative_authorized: true,
                };
            }
            return {
                name: name.trim(),
                email: email.trim(),
                ...(route.resource === "organizations" &&
                    sendEmail && { send_email: true }),
            };
        }
    }
    if (route.resource === "accept-invitation") {
        const token = field(data, "token");
        if (typeof token === "string" && invitationTokenPattern.test(token))
            return { token };
    }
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

const eventCursorPattern = /^[A-Za-z0-9_-]{1,192}$/;
const timestampPattern =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export async function proxyInspection(
    request: Pick<Request, "method" | "url">,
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
            if (route.resource === "events") {
                for (const [key, label] of [
                    ["organization_id", "organization"],
                    ["project_id", "project"],
                ]) {
                    const value = params.get(key);
                    if (value === null) continue;
                    if (!uuidPattern.test(value))
                        return problem(400, `This ${label} is invalid.`);
                    url.searchParams.set(key, value);
                }
                const endpoint = params.get("endpoint_id");
                if (endpoint !== null) {
                    if (!uuidPattern.test(endpoint))
                        return problem(400, "This endpoint is invalid.");
                    url.searchParams.set("endpoint_id", endpoint);
                }
                const before = params.get("before");
                if (before !== null) {
                    if (!eventCursorPattern.test(before))
                        return problem(400, "This page cursor is invalid.");
                    url.searchParams.set("before", before);
                }
                for (const key of ["received_from", "received_before"]) {
                    const value = params.get(key);
                    if (value === null) continue;
                    if (!timestampPattern.test(value))
                        return problem(400, "This date filter is invalid.");
                    url.searchParams.set(key, value);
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
            if (route.resource === "notifications") {
                if (upstream.status === 404)
                    return problem(404, "Phone notifications are unavailable.");
                if (upstream.status === 400 && data?.action === "confirm")
                    return problem(
                        400,
                        "The pairing code is invalid or expired. Check it or request a new code.",
                    );
                if (upstream.status === 503 && data?.action === "send_code")
                    return problem(
                        503,
                        "ntfy could not send the pairing code. Try again.",
                    );
            }
            if (route.resource === "create-notification-rule") {
                if (upstream.status === 409)
                    return problem(
                        409,
                        "Pair your phone in Phone notifications before saving a rule.",
                    );
                if (upstream.status === 400)
                    return problem(
                        400,
                        "Check the selected JSON field, exact value, and notification message.",
                    );
                if (upstream.status === 404)
                    return problem(
                        404,
                        "This event is unavailable for notification rules.",
                    );
            }
            if (
                route.resource === "notification-rules" &&
                upstream.status === 404
            )
                return problem(404, "Phone notifications are unavailable.");
            if (route.resource === "rotate-key" && upstream.status === 404) {
                return problem(
                    404,
                    "This URL could not be replaced. Refresh endpoint settings to see the current URL.",
                );
            }
            if (
                route.resource === "recover-organization" &&
                upstream.status === 404
            ) {
                return problem(
                    404,
                    "Recovery is available only for an existing organization without an administrator.",
                );
            }
            if (
                route.resource === "reissue-initial-invitation" &&
                upstream.status === 404
            ) {
                return problem(
                    404,
                    "No first-administrator invitation can be reissued for this organization.",
                );
            }
            const message =
                route.resource === "member-invitations" &&
                upstream.status === 409
                    ? "This address already has a pending invitation. Revoke that link before creating another."
                    : route.resource === "organizations" &&
                        upstream.status === 409
                      ? "An organization with that name already exists."
                      : route.resource === "accept-invitation" &&
                          upstream.status === 409
                        ? "You already accepted this invitation."
                        : route.resource === "accept-invitation" &&
                            upstream.status === 404
                          ? "This invitation is unavailable. Use the GitHub account it was sent to, or ask for a new link."
                          : backendErrors[upstream.status];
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
