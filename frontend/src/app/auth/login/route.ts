import {
    empty,
    field,
    json,
    problem,
    readJson,
    safeReturn,
} from "@/lib/server/http";
import {
    appMode,
    createSession,
    isSameOrigin,
    loginRejection,
    passwordMatches,
    setSessionCookie,
} from "@/lib/server/session";
import { supabaseOperatorMode } from "@/lib/server/github-auth";

export async function POST(request: Request) {
    if (appMode() !== "operator" || supabaseOperatorMode())
        return problem(404, "Operator sign-in is unavailable.");
    if (!isSameOrigin(request))
        return problem(403, "Open the sign-in page to continue.");
    let data: unknown;
    try {
        data = await readJson(request);
    } catch {
        return problem(400, "Enter an operator password to sign in.");
    }
    const rejection = loginRejection(request);
    if (rejection === 429) return empty(429, { "Retry-After": "60" });
    if (rejection === 503)
        return problem(503, "The operator sign-in proxy is not configured.");
    try {
        if (!passwordMatches(field(data, "password")))
            return problem(401, "The operator password is incorrect.");
        const response = json({
            redirect: safeReturn(field(data, "returnTo")),
        });
        setSessionCookie(response, "operator", createSession("operator").token);
        return response;
    } catch {
        return problem(503, "Operator sign-in is not configured.");
    }
}
