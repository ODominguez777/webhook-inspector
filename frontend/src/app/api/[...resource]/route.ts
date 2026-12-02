import type { NextRequest } from "next/server";
import { inspectDemo } from "@/lib/server/demo";
import { problem } from "@/lib/server/http";
import {
    operatorAccessToken,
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
    const mode = appMode();
    if (request.method !== "GET" && !isSameOrigin(request))
        return problem(403, "This request must come from the inspector.");
    const individual = supabaseOperatorMode();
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
    return proxyInspection(request, route, body, accessToken);
}

export { handle as GET, handle as POST, handle as PUT };
