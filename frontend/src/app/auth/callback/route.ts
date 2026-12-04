import { NextResponse } from "next/server";
import {
    githubAuthClient,
    inspectorRegistrationEpoch,
    registerInspectorSession,
    signOutGithub,
} from "@/lib/server/github-auth";
import { problem } from "@/lib/server/http";
import { pendingInvitation } from "@/lib/server/invitation";

export async function GET(request: Request) {
    const client = await githubAuthClient();
    if (!client) return problem(404, "GitHub sign-in is unavailable.");
    const code = new URL(request.url).searchParams.get("code");
    const epoch = code ? await inspectorRegistrationEpoch() : undefined;
    const result =
        code && epoch !== undefined
            ? await client.auth.exchangeCodeForSession(code)
            : null;
    const token = result?.data.session?.access_token;
    const registered =
        token && epoch !== undefined
            ? await registerInspectorSession(token, epoch)
            : false;
    if (token && !registered) await signOutGithub(client, token);
    const resume = (await pendingInvitation()) ? "/invite" : "/auth/github";
    const response = new NextResponse(null, {
        status: 303,
        headers: {
            Location: registered ? resume : `${resume}?failed=1`,
            "Cache-Control": "no-store",
        },
    });
    return response;
}
