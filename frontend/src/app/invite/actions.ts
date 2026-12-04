"use server";

import { redirect } from "next/navigation";
import {
    githubAuthClient,
    signOutGithub,
    startGithubSignIn,
    supabaseOperatorMode,
} from "@/lib/server/github-auth";
import { proxyInspection } from "@/lib/server/inspection-route";
import {
    invitationTokenPattern,
    pendingInvitation,
    setPendingInvitation,
} from "@/lib/server/invitation";

export async function continueInvitation(
    _previous: { error?: string },
    form: FormData,
): Promise<{ error?: string }> {
    if (!supabaseOperatorMode())
        return { error: "Organization invitations are unavailable." };

    const action = form.get("action");
    if (action === "cancel") {
        await setPendingInvitation();
        redirect("/");
    }
    const incoming = form.get("invitation");
    let token = await pendingInvitation();
    if (incoming !== null) {
        if (
            typeof incoming !== "string" ||
            !invitationTokenPattern.test(incoming)
        )
            return { error: "This invitation link is invalid." };
        token = incoming;
        await setPendingInvitation(token);
    }
    if (!token) return { error: "Open the original invitation link again." };

    const client = await githubAuthClient();
    if (!client) return { error: "GitHub sign-in is unavailable." };
    if (action === "login") {
        const { url, error } = await startGithubSignIn(client);
        if (!url) return { error };
        redirect(url);
    }
    if (action === "switch") {
        const { error } = await signOutGithub(client);
        if (error) return { error: "Could not switch accounts. Try again." };
        redirect("/invite");
    }
    if (action !== "accept")
        return { error: "Open the invitation link again." };

    const { data } = await client.auth.getSession();
    if (!data.session) redirect("/invite");
    const path = "/api/invitations/accept";
    const result = await proxyInspection(
        { method: "POST", url: path },
        { path, resource: "accept-invitation" },
        { token },
        data.session.access_token,
    );
    if (!result.ok && result.status !== 409) {
        const { message } = await result.json();
        return { error: message };
    }
    await setPendingInvitation();
    redirect("/auth/github");
}
