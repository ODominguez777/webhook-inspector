import { notFound, redirect } from "next/navigation";
import { Brand } from "@/features/inspector/primitives";
import { canOpenInspector } from "@/lib/github-auth-state";
import {
    githubAuthClient,
    githubEmailPasswordEnabled,
    githubPasswordAccount,
    readGithubAuthState,
} from "@/lib/server/github-auth";
import { EmailAuthForm } from "./form";
import styles from "./email-auth.module.css";

export const dynamic = "force-dynamic";

export default async function EmailAuthPage() {
    if (!githubEmailPasswordEnabled()) notFound();
    const client = await githubAuthClient(false);
    if (!client) notFound();
    const { data } = await client.auth.getSession();
    const account = data.session ? await githubPasswordAccount(client) : null;
    const setupUnavailable = Boolean(data.session && !account);
    if (setupUnavailable) {
        const state = await readGithubAuthState(client);
        if (!canOpenInspector(state.status, state.access, state.factorId))
            redirect("/auth/github");
    }

    return (
        <div className="workspace github-access">
            <header className="topbar">
                <Brand />
            </header>
            <main className={`github-access-layout ${styles.layout}`}>
                <section
                    className="github-access-card"
                    aria-labelledby="email-auth-title"
                >
                    <EmailAuthForm
                        email={account?.email}
                        setupUnavailable={setupUnavailable}
                    />
                </section>
            </main>
        </div>
    );
}
