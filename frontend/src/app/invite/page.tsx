import { Github } from "lucide-react";
import { notFound } from "next/navigation";
import { Brand } from "@/features/inspector/primitives";
import {
    githubAuthClient,
    readGithubAuthStatus,
    supabaseOperatorMode,
} from "@/lib/server/github-auth";
import { pendingInvitation } from "@/lib/server/invitation";
import { InvitationForm } from "./form";

export const dynamic = "force-dynamic";

export default async function InvitePage({
    searchParams,
}: {
    searchParams: Promise<{ failed?: string }>;
}) {
    if (!supabaseOperatorMode()) notFound();
    const [client, token, query] = await Promise.all([
        githubAuthClient(false),
        pendingInvitation(),
        searchParams,
    ]);
    const signedIn = client
        ? (await readGithubAuthStatus(client)) !== "signed-out"
        : false;
    return (
        <main className="login">
            <div className="login-brand">
                <Brand />
            </div>
            <section className="login-card" aria-labelledby="invite-title">
                <span className="login-symbol">
                    <Github size={22} aria-hidden="true" />
                </span>
                <h1 id="invite-title">Organization invitation</h1>
                <p>
                    {signedIn
                        ? "Accept if you’re signed in with the invited GitHub account, or choose another account. If needed, the inspector will ask for your authenticator next."
                        : "Sign in with the GitHub account this invitation was sent to. Then accept the invitation and verify your access with an authenticator."}
                </p>
                <InvitationForm
                    ready={Boolean(token)}
                    signedIn={signedIn}
                    error={
                        query.failed === "1"
                            ? "GitHub sign-in could not be completed."
                            : undefined
                    }
                />
            </section>
        </main>
    );
}
