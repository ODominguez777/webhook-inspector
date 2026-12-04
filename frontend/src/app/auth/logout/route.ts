import type { NextRequest } from "next/server";
import { empty, problem } from "@/lib/server/http";
import {
    githubAuthClient,
    signOutGithub,
    supabaseOperatorMode,
} from "@/lib/server/github-auth";
import {
    appMode,
    getSession,
    isSameOrigin,
    revokeSession,
    sessionName,
    setSessionCookie,
} from "@/lib/server/session";

export async function POST(request: NextRequest) {
    if (appMode() !== "operator")
        return problem(404, "Operator sign-out is unavailable.");
    if (!isSameOrigin(request))
        return problem(403, "This request must come from the inspector.");
    if (supabaseOperatorMode()) {
        const client = await githubAuthClient();
        if (!client) return problem(503, "Sign-out is unavailable.");
        const { error } = await signOutGithub(client);
        return error ? problem(502, "Sign-out failed.") : empty();
    }
    const session = getSession(
        request.cookies.get(sessionName("operator"))?.value,
        "operator",
    );
    if (session) revokeSession(session.id);
    const response = empty();
    setSessionCookie(response, "operator", "");
    return response;
}
