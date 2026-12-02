import type { NextRequest } from "next/server";
import { empty, problem, safeReturn } from "@/lib/server/http";
import {
    appMode,
    createSession,
    getSession,
    sessionName,
    setSessionCookie,
} from "@/lib/server/session";

export function GET(request: NextRequest) {
    if (appMode() !== "demo")
        return problem(404, "The public demo is unavailable.");
    try {
        const response = empty(303, {
            Location: safeReturn(request.nextUrl.searchParams.get("returnTo")),
        });
        if (
            !getSession(request.cookies.get(sessionName("demo"))?.value, "demo")
        ) {
            setSessionCookie(response, "demo", createSession("demo").token);
        }
        return response;
    } catch {
        return problem(503, "The demo session is not configured.");
    }
}
