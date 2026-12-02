import { NextResponse } from "next/server";
import { githubAuthClient } from "@/lib/server/github-auth";
import { problem } from "@/lib/server/http";

export async function GET(request: Request) {
    const client = await githubAuthClient();
    if (!client) return problem(404, "GitHub sign-in is unavailable.");
    const code = new URL(request.url).searchParams.get("code");
    const result = code ? await client.auth.exchangeCodeForSession(code) : null;
    const response = new NextResponse(null, {
        status: 303,
        headers: {
            Location:
                result && !result.error
                    ? "/auth/github"
                    : "/auth/github?failed=1",
            "Cache-Control": "no-store",
        },
    });
    return response;
}
