"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
    type GithubAuthState,
    canOpenInspector,
} from "@/lib/github-auth-state";
import {
    githubAuthClient,
    readGithubAuthState,
    readGithubAuthStatus,
} from "@/lib/server/github-auth";

async function finishGithubAuth(
    client: NonNullable<Awaited<ReturnType<typeof githubAuthClient>>>,
) {
    const state = await readGithubAuthState(client);
    if (canOpenInspector(state.status, state.access, state.factorId))
        redirect("/");
    return state;
}

export async function updateGithubAuth(
    previous: GithubAuthState,
    form: FormData,
): Promise<GithubAuthState> {
    const client = await githubAuthClient();
    if (!client)
        return {
            access: "unavailable",
            error: "GitHub sign-in is unavailable.",
        };
    const action = form.get("action");
    if (action === "login") {
        const origin =
            process.env.APP_ORIGIN ?? (await headers()).get("origin");
        if (!origin) return { error: "The sign-in origin is unavailable." };
        const { data, error } = await client.auth.signInWithOAuth({
            provider: "github",
            options: { redirectTo: new URL("/auth/callback", origin).href },
        });
        if (error || !data.url)
            return { error: "GitHub sign-in could not start." };
        redirect(data.url);
    }
    if (action === "logout") {
        const { error } = await client.auth.signOut({ scope: "local" });
        return error
            ? { ...previous, error: "Could not cancel sign-in. Try again." }
            : { status: "signed-out" };
    }
    const status = await readGithubAuthStatus(client);
    if (status !== "mfa") return finishGithubAuth(client);
    const { data: factors, error: listError } =
        await client.auth.mfa.listFactors();
    if (listError)
        return {
            ...previous,
            status,
            error: "Could not load authenticator apps.",
        };
    if (action === "verify") {
        const code = form.get("code");
        const factorId = form.get("factorId");
        if (
            typeof code !== "string" ||
            !/^\d{6}$/.test(code) ||
            typeof factorId !== "string" ||
            !factors.all.some(
                (factor) =>
                    factor.id === factorId && factor.factor_type === "totp",
            )
        )
            return {
                ...previous,
                status,
                error: "Enter a six-digit authenticator code.",
            };
        const { error } = await client.auth.mfa.challengeAndVerify({
            factorId,
            code,
        });
        if (error)
            return {
                ...previous,
                status,
                error: "The code could not be verified.",
            };
        return finishGithubAuth(client);
    }
    const current = await finishGithubAuth(client);
    if (action !== "enroll") return current;
    if (
        current.status !== "mfa" ||
        (current.access !== "mfa-required" && current.access !== "preview")
    )
        return current;
    const existing = factors.totp[0];
    if (existing) return { ...current, factorId: existing.id };

    for (const factor of factors.all) {
        if (factor.factor_type === "totp" && factor.status === "unverified") {
            const { error } = await client.auth.mfa.unenroll({
                factorId: factor.id,
            });
            if (error)
                return {
                    ...current,
                    error: "Could not restart authenticator setup.",
                };
        }
    }
    const { data, error } = await client.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Webhook Inspector",
    });
    if (error)
        return { ...current, error: "Could not set up an authenticator app." };
    const prefix = "data:image/svg+xml;utf-8,";
    const svg = data.totp.qr_code;
    return {
        ...current,
        factorId: data.id,
        secret: data.totp.secret,
        qrCode: svg?.startsWith(prefix)
            ? "data:image/svg+xml," +
              encodeURIComponent(svg.slice(prefix.length))
            : undefined,
    };
}
