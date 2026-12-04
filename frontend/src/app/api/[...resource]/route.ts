import type { NextRequest } from "next/server";
import { inspectDemo } from "@/lib/server/demo";
import { problem } from "@/lib/server/http";
import { emailCreatedInvitation } from "@/lib/server/invitation-email";
import {
    operatorAccessToken,
    supabaseNtfyEnabled,
    supabaseOperatorMode,
} from "@/lib/server/github-auth";
import {
    inspectionRoute,
    mutationBody,
    proxyInspection,
} from "@/lib/server/inspection-route";
import {
    appMode,
    getSession,
    isSameOrigin,
    sessionName,
} from "@/lib/server/session";

async function handle(
    request: NextRequest,
    { params }: { params: Promise<{ resource: string[] }> },
) {
    const route = inspectionRoute((await params).resource, request.method);
    if (!route) return problem(404, "This action could not be found.");
    const notificationResource = [
        "notifications",
        "notification-rules",
        "create-notification-rule",
        "update-notification-rule",
    ].includes(route.resource);
    if (notificationResource && !supabaseNtfyEnabled())
        return problem(404, "Phone notifications are unavailable.");
    const mode = appMode();
    const site = request.headers.get("sec-fetch-site");
    if (
        (request.method !== "GET" && !isSameOrigin(request)) ||
        (route.resource === "notification-rules" &&
            (site === "cross-site" ||
                site === "same-site" ||
                (request.headers.has("origin") && !isSameOrigin(request))))
    )
        return problem(403, "This request must come from the inspector.");
    const individual = supabaseOperatorMode();
    if (
        !individual &&
        [
            "installation",
            "reissue-initial-invitation",
            "recover-organization",
            "organizations",
            "accept-invitation",
            "members",
            "audit",
            "member-access",
            "member-invitations",
            "revoke-member-access",
        ].includes(route.resource)
    )
        return problem(404, "This action could not be found.");
    const accessToken = individual ? await operatorAccessToken() : undefined;
    const session = getSession(
        individual ? undefined : request.cookies.get(sessionName(mode))?.value,
        mode,
    );
    if (!session && !accessToken)
        return problem(
            401,
            "Your session has expired. Open the inspector again.",
        );
    let body;
    try {
        body = await mutationBody(request, route);
    } catch {
        return problem(400, "Check the submitted fields and try again.");
    }
    if (mode === "demo" && session)
        return inspectDemo(route, session, request.method, body);
    if (body?.send_email === true && typeof body.email === "string") {
        const { email, ...fields } = body;
        delete fields.send_email;
        const invitation = await proxyInspection(
            request,
            route,
            { ...fields, email },
            accessToken,
        );
        return emailCreatedInvitation(invitation, email);
    }
    return proxyInspection(request, route, body, accessToken);
}

export { handle as GET, handle as POST, handle as PUT };
