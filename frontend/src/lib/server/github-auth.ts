import "server-only";
import { type CookieMethodsServer, createServerClient } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import {
    canOpenInspector,
    type GithubAuthState,
    type InspectorAccess,
} from "@/lib/github-auth-state";
import { appMode } from "./session";

export function supabaseOperatorMode() {
    return appMode() === "operator" && process.env.OPERATOR_AUTH === "supabase";
}

export function supabaseNtfyEnabled() {
    return (
        supabaseOperatorMode() && process.env.SUPABASE_NTFY_ENABLED === "true"
    );
}

export function githubEmailPasswordEnabled() {
    return (
        supabaseOperatorMode() &&
        process.env.SUPABASE_EMAIL_PASSWORD_ENABLED === "true"
    );
}

export function verifiedGithubPrimaryEmail(
    user: Pick<
        User,
        "app_metadata" | "email" | "email_confirmed_at" | "identities"
    >,
) {
    const { providers } = user.app_metadata;
    const { email } = user;
    if (
        !email ||
        !user.email_confirmed_at ||
        !Array.isArray(providers) ||
        !providers.includes("github")
    )
        return undefined;

    const verified = user.identities?.some(
        ({ provider, identity_data }) =>
            provider === "github" &&
            identity_data?.email_verified === true &&
            typeof identity_data.email === "string" &&
            identity_data.email.toLowerCase() === email.toLowerCase(),
    );
    return verified ? email : undefined;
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
    if (response.status === 401) return "expired";
    if (response.status === 403)
        return response.headers.get("x-inspector-access") === "mfa-required"
            ? "mfa-required"
            : "forbidden";
    return "unavailable";
}

export async function inspectorSessionAccess(
    token: string,
): Promise<InspectorAccess> {
    const response = await requestInspectorSession(
        "/api/session",
        token,
        "GET",
    );
    await response?.body?.cancel();
    return response ? inspectorAccessFromResponse(response) : "unavailable";
}

async function requestInspectorSession(
    path:
        | "/api/session"
        | "/api/session/register"
        | "/api/session/revoke"
        | "/api/session/registration-epoch",
    token: string | undefined,
    method: "GET" | "POST",
    epoch?: number,
) {
    const base = process.env.BACKEND_URL;
    const serviceToken = process.env.OPERATOR_API_TOKEN;
    if (!base || !serviceToken) return;
    try {
        return await fetch(new URL(path, base), {
            method,
            headers: {
                Authorization: `Bearer ${serviceToken}`,
                ...(token && { "X-Inspector-Session": token }),
                ...(epoch !== undefined && {
                    "Content-Type": "application/json",
                }),
            },
            body: epoch === undefined ? undefined : JSON.stringify({ epoch }),
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(10000),
        });
    } catch {
        return;
    }
}

export async function inspectorRegistrationEpoch() {
    const response = await requestInspectorSession(
        "/api/session/registration-epoch",
        undefined,
        "GET",
    );
    if (!response?.ok) {
        await response?.body?.cancel();
        return;
    }
    const epoch: unknown = await response.json().then(
        (body) => body?.epoch,
        () => undefined,
    );
    if (typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch >= 0)
        return epoch;
}

export async function registerInspectorSession(token: string, epoch: number) {
    const response = await requestInspectorSession(
        "/api/session/register",
        token,
        "POST",
        epoch,
    );
    await response?.body?.cancel();
    return response?.status === 204;
}

export async function signOutGithub(
    client: NonNullable<Awaited<ReturnType<typeof githubAuthClient>>>,
    knownToken?: string,
) {
    const token =
        knownToken ??
        (await client.auth.getSession()).data.session?.access_token;
    if (token) {
        const response = await requestInspectorSession(
            "/api/session/revoke",
            token,
            "POST",
        );
        await response?.body?.cancel();
    }
    return client.auth.signOut({ scope: "local" });
}

export function githubAuthStatus(
    providers: unknown,
    aal: unknown,
    amr?: unknown,
    emailPasswordEnabled = false,
) {
    if (!Array.isArray(providers) || !providers.includes("github"))
        return "signed-out";
    if (
        !emailPasswordEnabled &&
        Array.isArray(amr) &&
        amr.some((entry) => entry?.method === "password") &&
        !amr.some((entry) => entry?.method === "oauth")
    )
        return "signed-out";
    if (aal === "aal2")
        return Array.isArray(amr) &&
            amr.some((entry) => entry?.method === "totp")
            ? "verified"
            : "mfa";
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

export async function githubPasswordAccount(
    client: NonNullable<Awaited<ReturnType<typeof githubAuthClient>>>,
) {
    if (!githubEmailPasswordEnabled()) return null;
    const { data, error } = await client.auth.getClaims();
    if (error || !data) return null;
    const { amr, sub } = data.claims;
    if (
        !Array.isArray(amr) ||
        !amr.some(
            (entry) => typeof entry === "object" && entry?.method === "oauth",
        )
    )
        return null;

    const [{ data: userData, error: userError }, state] = await Promise.all([
        client.auth.getUser(),
        readGithubAuthState(client),
    ]);
    if (
        userError ||
        !userData.user ||
        sub !== userData.user.id ||
        !canOpenInspector(state.status, state.access, state.factorId)
    )
        return null;

    const email = verifiedGithubPrimaryEmail(userData.user);
    return email ? { email, userId: userData.user.id } : null;
}

export async function startGithubSignIn(
    client: NonNullable<Awaited<ReturnType<typeof githubAuthClient>>>,
    { chooseAccount = false }: { chooseAccount?: boolean } = {},
) {
    const origin = process.env.APP_ORIGIN ?? (await headers()).get("origin");
    if (!origin) return { error: "The sign-in origin is unavailable." };
    const { data, error } = await client.auth.signInWithOAuth({
        provider: "github",
        options: {
            redirectTo: new URL("/auth/callback", origin).href,
            ...(chooseAccount && { queryParams: { prompt: "select_account" } }),
        },
    });
    return error || !data.url
        ? { error: "GitHub sign-in could not start." }
        : { url: data.url };
}

export async function readGithubAuthStatus(
    client: NonNullable<Awaited<ReturnType<typeof githubAuthClient>>>,
) {
    const { data, error } = await client.auth.getClaims();
    if (error || !data) return "signed-out";
    return githubAuthStatus(
        data.claims.app_metadata?.providers,
        data.claims.aal,
        data.claims.amr,
        githubEmailPasswordEnabled(),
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
    if (access === "expired")
        return {
            status: "signed-out",
            access,
            error: "Your inspector session has expired. Sign in again to continue.",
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
