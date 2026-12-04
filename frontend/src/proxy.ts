import { type NextRequest, NextResponse } from "next/server";
import {
    createGithubAuthClient,
    supabaseOperatorMode,
} from "@/lib/server/github-auth";

export async function proxy(request: NextRequest) {
    if (!supabaseOperatorMode()) return NextResponse.next();

    let response = NextResponse.next({ request });
    const client = createGithubAuthClient({
        getAll: () => request.cookies.getAll(),
        setAll: (values, headers) => {
            for (const { name, value } of values)
                request.cookies.set(name, value);
            const updated = NextResponse.next({ request });
            for (const cookie of response.cookies.getAll())
                updated.cookies.set(cookie);
            for (const [name, value] of response.headers) {
                if (
                    name === "cache-control" ||
                    name === "expires" ||
                    name === "pragma"
                )
                    updated.headers.set(name, value);
            }
            for (const { name, value, options } of values)
                updated.cookies.set(name, value, options);
            for (const [name, value] of Object.entries(headers))
                updated.headers.set(name, value);
            response = updated;
        },
    });
    await client?.auth.getSession();
    return response;
}

export const config = {
    matcher: ["/", "/events/:path*", "/auth/github", "/auth/email", "/invite"],
};
