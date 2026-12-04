"use server";

import type { CookieMethodsServer } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
    createGithubAuthClient,
    githubAuthClient,
    githubEmailPasswordEnabled,
    githubPasswordAccount,
    inspectorRegistrationEpoch,
    inspectorSessionAccess,
    registerInspectorSession,
    signOutGithub,
    verifiedGithubPrimaryEmail,
} from "@/lib/server/github-auth";
import { isSameOrigin, loginRejection } from "@/lib/server/session";

type FormState = { error?: string; success?: string };

async function allowEmailAction() {
    if (!githubEmailPasswordEnabled()) return null;
    const request = new Request("http://localhost", {
        method: "POST",
        headers: await headers(),
    });
    return isSameOrigin(request) ? request : null;
}

export async function signInWithEmail(
    _state: FormState,
    form: FormData,
): Promise<FormState> {
    const failure = { error: "Email sign-in could not be completed." };
    const request = await allowEmailAction();
    if (!request) return failure;
    if (loginRejection(request))
        return {
            error: "Email sign-in is temporarily unavailable. Try again shortly.",
        };

    const rawEmail = form.get("email");
    const password = form.get("password");
    const email = typeof rawEmail === "string" ? rawEmail.trim() : "";
    if (
        !email ||
        email.length > 254 ||
        typeof password !== "string" ||
        !password ||
        password.length > 1024
    )
        return failure;

    const jar = await cookies();
    const pendingCookies: Parameters<
        NonNullable<CookieMethodsServer["setAll"]>
    >[0] = [];
    const client = createGithubAuthClient({
        getAll: () => jar.getAll(),
        setAll: (values) => {
            pendingCookies.push(...values);
        },
    });
    if (!client || (await client.auth.getSession()).data.session)
        return failure;

    const epoch = await inspectorRegistrationEpoch();
    if (epoch === undefined) return failure;
    const { data, error } = await client.auth.signInWithPassword({
        email,
        password,
    });
    if (error || !data.user || !data.session) return failure;
    const primaryEmail = verifiedGithubPrimaryEmail(data.user);
    const token = data.session.access_token;
    const registered =
        primaryEmail?.toLowerCase() === email.toLowerCase() &&
        (await registerInspectorSession(token, epoch));
    const access = registered
        ? await inspectorSessionAccess(token)
        : "forbidden";
    if (access !== "allowed" && access !== "mfa-required") {
        await signOutGithub(client, token);
        return failure;
    }

    for (const { name, value, options } of pendingCookies)
        jar.set(name, value, options);
    redirect("/auth/github");
}

export async function setEmailPassword(
    _state: FormState,
    form: FormData,
): Promise<FormState> {
    const failure = {
        error: "Your password could not be saved. Sign in with GitHub and try again.",
    };
    if (!(await allowEmailAction())) return failure;
    const client = await githubAuthClient();
    if (!client) return failure;
    const account = await githubPasswordAccount(client);
    if (!account) return failure;

    const password = form.get("password");
    if (
        typeof password !== "string" ||
        [...password].length < 12 ||
        Buffer.byteLength(password, "utf8") > 72
    )
        return { error: "Use at least 12 characters and at most 72 bytes." };
    if (form.get("confirmation") !== password)
        return { error: "The passwords do not match." };

    const { data, error } = await client.auth.updateUser({ password });
    if (error || data.user?.id !== account.userId) return failure;
    return { success: "Password saved. You can use your email to sign in." };
}
