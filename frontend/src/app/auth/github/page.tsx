import { notFound, redirect } from "next/navigation";
import { Brand, Method, Status } from "@/features/inspector/primitives";
import { canOpenInspector } from "@/lib/github-auth-state";
import {
    githubAuthClient,
    githubEmailPasswordEnabled,
    readGithubAuthState,
} from "@/lib/server/github-auth";
import { GithubAuthForm } from "./form";

export default async function GithubAuthPage({
    searchParams,
}: {
    searchParams: Promise<{ failed?: string }>;
}) {
    const client = await githubAuthClient(false);
    if (!client) notFound();
    const [state, query] = await Promise.all([
        readGithubAuthState(client),
        searchParams,
    ]);
    if (canOpenInspector(state.status, state.access, state.factorId))
        redirect("/");
    const error =
        query.failed === "1"
            ? "GitHub sign-in could not be completed."
            : state.error;
    return (
        <div className="workspace github-access">
            <header className="topbar">
                <Brand />
            </header>
            <main className="github-access-layout">
                <section
                    className="github-access-card"
                    aria-labelledby="github-auth-title"
                >
                    <GithubAuthForm
                        initialState={{ ...state, error }}
                        emailPasswordEnabled={githubEmailPasswordEnabled()}
                    />
                </section>
                <aside
                    className="github-access-preview"
                    aria-labelledby="github-preview-title"
                >
                    <h2 id="github-preview-title">From request to delivery</h2>
                    <p>
                        Inspect headers and payloads, then trace what happened
                        on delivery.
                    </p>
                    <figure className="github-access-sample">
                        <figcaption>Sample event</figcaption>
                        <div className="github-access-sample-meta">
                            <Method method="POST" />
                            <code>/webhooks/[redacted]</code>
                            <Status state="capture_only" />
                        </div>
                        <pre>
                            <code>
                                {"{\n  "}
                                <span className="syntax-key">{'"type"'}</span>
                                {": "}
                                <span className="syntax-string">
                                    {'"invoice.paid"'}
                                </span>
                                {",\n  "}
                                <span className="syntax-key">{'"test"'}</span>
                                {": "}
                                <span className="syntax-literal">true</span>
                                {"\n}"}
                            </code>
                        </pre>
                    </figure>
                </aside>
            </main>
        </div>
    );
}
