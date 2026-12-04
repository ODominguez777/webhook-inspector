"use client";

import { ArrowRight, Github, ShieldCheck } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useActionState } from "react";
import { ErrorMessage, Spinner } from "@/features/inspector/primitives";
import type { GithubAuthState } from "@/lib/github-auth-state";
import { updateGithubAuth } from "./actions";

export function GithubAuthForm({
    initialState,
    emailPasswordEnabled = false,
}: {
    initialState: GithubAuthState;
    emailPasswordEnabled?: boolean;
}) {
    const [state, action, pending] = useActionState(
        updateGithubAuth,
        initialState,
    );
    const status = state.status ?? initialState.status;
    const button = "button button-primary github-access-primary";
    const signedOut = status === "signed-out";
    const verified = status === "verified";
    const showMfa =
        status === "mfa" &&
        (state.access === "mfa-required" ||
            state.access === "preview" ||
            (state.access === "allowed" && Boolean(state.factorId)));
    const Icon = signedOut ? Github : ShieldCheck;

    return (
        <>
            <span className="login-symbol">
                <Icon size={23} aria-hidden="true" />
            </span>
            <h1 id="github-auth-title">
                {signedOut
                    ? "Sign in to your inspector"
                    : verified
                      ? "Verification complete"
                      : showMfa
                        ? "Verify your identity"
                        : "Inspector access"}
            </h1>
            <p className="github-access-intro">
                {emailPasswordEnabled
                    ? signedOut
                        ? "Sign in to the webhook workspaces you have access to."
                        : showMfa
                          ? "Verify with your authenticator app to finish signing in to the inspector."
                          : verified
                            ? "Your sign-in and authenticator code have been verified."
                            : "You are signed in."
                    : signedOut
                      ? "Use GitHub to open the webhook workspaces you have access to."
                      : verified
                        ? "GitHub sign-in and your authenticator code have been verified."
                        : showMfa
                          ? "You’re signed in with GitHub. Verify with your authenticator app to finish signing in to the inspector."
                          : "You signed in with GitHub."}
            </p>
            <form className="github-access-form" action={action}>
                {signedOut && (
                    <span className="sr-only" role="status">
                        {pending ? "Opening GitHub…" : ""}
                    </span>
                )}
                {signedOut && emailPasswordEnabled && (
                    <Link
                        className="text-button github-access-signout"
                        href="/auth/email"
                    >
                        Sign in with email
                    </Link>
                )}
                {signedOut && (
                    <button
                        className={button}
                        disabled={pending}
                        name="action"
                        value="login"
                    >
                        <Github size={18} aria-hidden="true" />
                        <span>
                            {pending
                                ? "Opening GitHub…"
                                : "Continue with GitHub"}
                        </span>
                        {pending ? (
                            <Spinner />
                        ) : (
                            <ArrowRight size={17} aria-hidden="true" />
                        )}
                    </button>
                )}
                {showMfa && !state.factorId && (
                    <button
                        className={button}
                        disabled={pending}
                        name="action"
                        value="enroll"
                    >
                        <span>Set up an authenticator app</span>
                        <ArrowRight size={17} aria-hidden="true" />
                    </button>
                )}
                {showMfa && state.factorId && (
                    <>
                        {state.secret && (
                            <div className="github-access-setup">
                                {state.qrCode?.startsWith(
                                    "data:image/svg+xml,",
                                ) && (
                                    <>
                                        <p>
                                            Scan this QR code with your
                                            authenticator app.
                                        </p>
                                        <Image
                                            src={state.qrCode}
                                            width={176}
                                            height={176}
                                            alt="Authenticator setup QR code"
                                            unoptimized
                                        />
                                    </>
                                )}
                                <details open={!state.qrCode}>
                                    <summary>Use a manual setup key</summary>
                                    <code>{state.secret}</code>
                                </details>
                            </div>
                        )}
                        <input
                            type="hidden"
                            name="factorId"
                            value={state.factorId}
                        />
                        <label htmlFor="github-auth-code">
                            Authenticator code
                        </label>
                        <input
                            id="github-auth-code"
                            name="code"
                            autoComplete="one-time-code"
                            inputMode="numeric"
                            maxLength={6}
                            aria-describedby="github-code-hint"
                        />
                        <p id="github-code-hint" className="field-hint">
                            Enter the six-digit code shown in your app.
                        </p>
                        <button
                            className={button}
                            disabled={pending}
                            name="action"
                            value="verify"
                        >
                            Verify code
                        </button>
                    </>
                )}
                {verified && state.access === "preview" && (
                    <p>Inspector access requires an authorized membership.</p>
                )}
                {state.error && <ErrorMessage>{state.error}</ErrorMessage>}
                {!signedOut && (
                    <button
                        className="text-button github-access-signout"
                        disabled={pending}
                        name="action"
                        value="logout"
                    >
                        Cancel sign-in
                    </button>
                )}
            </form>
        </>
    );
}
