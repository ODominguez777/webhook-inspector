"use client";

import { Mail } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { ErrorMessage, Spinner } from "@/features/inspector/primitives";
import { setEmailPassword, signInWithEmail } from "./actions";
import styles from "./email-auth.module.css";

export function EmailAuthForm({
    email,
    setupUnavailable,
}: {
    email?: string;
    setupUnavailable: boolean;
}) {
    const setup = Boolean(email) || setupUnavailable;
    const [state, action, pending] = useActionState(
        setup ? setEmailPassword : signInWithEmail,
        {},
    );

    return (
        <>
            <span className="login-symbol">
                <Mail size={23} aria-hidden="true" />
            </span>
            <h1 id="email-auth-title">
                {setup ? "Email sign-in" : "Sign in with email"}
            </h1>
            <p className={`github-access-intro ${styles.intro}`}>
                {setupUnavailable ? (
                    "Sign in with GitHub and confirm your primary email to set an inspector password."
                ) : setup ? (
                    <>
                        Set a password for <strong>{email}</strong>.
                    </>
                ) : (
                    "Use your verified email and the password you set in Webhook Inspector."
                )}
            </p>
            {!setupUnavailable && !state.success && (
                <form
                    className={`github-access-form ${styles.form}`}
                    action={action}
                >
                    {!setup && (
                        <>
                            <label htmlFor="auth-email">Email</label>
                            <input
                                id="auth-email"
                                name="email"
                                type="email"
                                autoComplete="username"
                                maxLength={254}
                                required
                            />
                        </>
                    )}
                    <label htmlFor="email-password">Password</label>
                    <input
                        id="email-password"
                        name="password"
                        type="password"
                        autoComplete={
                            setup ? "new-password" : "current-password"
                        }
                        minLength={setup ? 12 : undefined}
                        maxLength={setup ? 72 : 1024}
                        required
                    />
                    {setup && (
                        <>
                            <label htmlFor="email-password-confirmation">
                                Confirm password
                            </label>
                            <input
                                id="email-password-confirmation"
                                name="confirmation"
                                type="password"
                                autoComplete="new-password"
                                minLength={12}
                                maxLength={72}
                                required
                            />
                        </>
                    )}
                    <button
                        className="button button-primary github-access-primary"
                        disabled={pending}
                    >
                        {setup ? "Save password" : "Continue"}
                        {pending && <Spinner />}
                    </button>
                    {state.error && <ErrorMessage>{state.error}</ErrorMessage>}
                </form>
            )}
            {state.success && <p role="status">{state.success}</p>}
            <Link
                className={`text-button ${styles.back}`}
                href={setup ? "/" : "/auth/github"}
            >
                {setup ? "Back to inspector" : "Sign in with GitHub"}
            </Link>
        </>
    );
}
