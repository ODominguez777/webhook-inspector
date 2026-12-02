import "server-only";
import { type CookieMethodsServer, createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { GithubAuthState, InspectorAccess } from "@/lib/github-auth-state";
import { appMode } from "./session";

export function supabaseOperatorMode() {
    return appMode() === "operator" && process.env.OPERATOR_AUTH === "supabase";
}

export async function operatorAccessToken(writable = true) {
    const client = await githubAuthClient(writable);
    const result = await client?.auth.getSession();
    return result?.data.session?.access_token;
}

export function inspectorAccessFromResponse(
    response: Response,
): InspectorAccess {
    if (response.status === 204) return "allowed";
    if (response.status === 403)
        return response.headers.get("x-inspector-access") === "mfa-required"
            ? "mfa-required"
            : "forbidden";
    return "unavailable";
}

export async function inspectorSessionAccess(
    token: string,
): Promise<InspectorAccess> {
    const base = process.env.BACKEND_URL;
    const serviceToken = process.env.OPERATOR_API_TOKEN;
    if (!base || !serviceToken) return "unavailable";
    try {
        const response = await fetch(new URL("/api/session", base), {
            headers: {
                Authorization: `Bearer ${serviceToken}`,
                "X-Inspector-Session": token,
            },
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(10000),
        });
        await response.body?.cancel();
        return inspectorAccessFromResponse(response);
    } catch {
        return "unavailable";
    }
}

export function githubAuthStatus(providers: unknown, aal: unknown) {
    if (!Array.isArray(providers) || !providers.includes("github"))
        return "signed-out";
    if (aal === "aal2") return "verified";
    if (aal === "aal1") return "mfa";
    return "signed-out";
}

export function createGithubAuthClient(cookieMethods: CookieMethodsServer) {
    const url =
        process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key =
        process.env.SUPABASE_PUBLISHABLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (appMode() !== "operator" || !url || !key) return null;
    return createServerClient(url, key, {
        cookieOptions: {
            name: "wi-github-auth",
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.ALLOW_INSECURE_HTTP !== "true",
        },
        cookies: cookieMethods,
    });
}

export async function githubAuthClient(writable = true) {
    const jar = await cookies();
    return createGithubAuthClient({
        getAll: () => jar.getAll(),
        setAll: (values) => {
            if (!writable) return;
            for (const { name, value, options } of values)
                jar.set(name, value, options);
        },
    });
}

export async function readGithubAuthStatus(
    client: NonNullable<Awaited<ReturnType<typeof githubAuthClient>>>,
) {
    const { data, error } = await client.auth.getClaims();
    if (error || !data) return "signed-out";
    return githubAuthStatus(
        data.claims.app_metadata?.providers,
        data.claims.aal,
    );
}

export async function readGithubAuthState(
    client: NonNullable<Awaited<ReturnType<typeof githubAuthClient>>>,
): Promise<GithubAuthState> {
    const status = await readGithubAuthStatus(client);
    if (status === "signed-out") return { status };

    let access: InspectorAccess = "preview";
    if (supabaseOperatorMode()) {
        const { data } = await client.auth.getSession();
        access = data.session
            ? await inspectorSessionAccess(data.session.access_token)
            : "unavailable";
    }
    if (access === "forbidden")
        return {
            status,
            access,
            error: "Your GitHub account has no inspector membership.",
        };
    if (access === "unavailable")
        return {
            status,
            access,
            error: "Could not check inspector access. Reload to try again.",
        };
    if (status === "verified") return { status, access };

    const { data, error } = await client.auth.mfa.listFactors();
    if (error)
        return {
            status,
            access: "unavailable",
            error: "Could not load your authenticator. Reload to try again.",
        };
    return { status, access, factorId: data.totp[0]?.id };
}
