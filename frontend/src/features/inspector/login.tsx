"use client";

import { ArrowRight, LockKeyhole } from "lucide-react";
import { type FormEvent, useState } from "react";
import { errorMessage, request } from "./api";
import { Brand, ErrorMessage, Spinner } from "./primitives";

export function Login({ returnTo }: { returnTo: string }) {
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const password = new FormData(event.currentTarget).get("password");
        setPending(true);
        setError("");
        try {
            const result = await request<{ redirect: string }>("/auth/login", {
                method: "POST",
                data: { password, returnTo },
            });
            window.location.replace(result.redirect);
        } catch (error) {
            setError(errorMessage(error));
            setPending(false);
        }
    }

    return (
        <main className="login">
            <div className="login-brand">
                <Brand />
            </div>
            <section className="login-card" aria-labelledby="login-title">
                <span className="login-symbol">
                    <LockKeyhole size={22} aria-hidden="true" />
                </span>
                <h1 id="login-title">Sign in</h1>
                <p>
                    Enter the operator password to open your webhook inspector.
                </p>
                <form onSubmit={submit}>
                    <label htmlFor="password">Operator password</label>
                    <input
                        id="password"
                        name="password"
                        type="password"
                        required
                        autoComplete="current-password"
                    />
                    {error && <ErrorMessage>{error}</ErrorMessage>}
                    <button
                        className="button button-primary login-submit"
                        disabled={pending}
                    >
                        {pending ? "Signing in…" : "Sign in"}{" "}
                        {pending ? (
                            <Spinner />
                        ) : (
                            <ArrowRight size={17} aria-hidden="true" />
                        )}
                    </button>
                </form>
            </section>
        </main>
    );
}
