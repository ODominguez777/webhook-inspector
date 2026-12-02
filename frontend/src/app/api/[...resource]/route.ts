import type { NextRequest } from "next/server";
import { inspectDemo } from "@/lib/server/demo";
import { problem } from "@/lib/server/http";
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
    const session = getSession(
        request.cookies.get(sessionName(mode))?.value,
        mode,
    );
    if (!session)
        return problem(
            401,
            "Your session has expired. Open the inspector again.",
        );
    if (request.method !== "GET" && !isSameOrigin(request))
        return problem(403, "This request must come from the inspector.");
    let body;
    try {
        body = await mutationBody(request, route);
    } catch {
        return problem(400, "Check the submitted fields and try again.");
    }
    if (mode === "demo")
        return inspectDemo(route, session, request.method, body);
    return proxyInspection(request, route, body);
}

export { handle as GET, handle as POST, handle as PUT };
