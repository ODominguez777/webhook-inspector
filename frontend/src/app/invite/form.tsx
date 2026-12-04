"use client";

import { Github } from "lucide-react";
import { useActionState } from "react";
import { ErrorMessage, Spinner } from "@/features/inspector/primitives";
import { continueInvitation } from "./actions";

export function InvitationForm({
    ready,
    signedIn,
    error,
}: {
    ready: boolean;
    signedIn: boolean;
    error?: string;
}) {
    const [state, action, pending] = useActionState(continueInvitation, {});
    const message = state.error ?? error;
    return (
        <form
            action={(data) => {
                const token = new URLSearchParams(
                    window.location.hash.slice(1),
                ).get("token");
                if (token) {
                    data.set("invitation", token);
                    window.history.replaceState(
                        window.history.state,
                        "",
                        "/invite",
                    );
                }
                action(data);
            }}
        >
            {message && <ErrorMessage>{message}</ErrorMessage>}
            <button
                className="button button-primary login-submit"
                name="action"
                value={signedIn ? "accept" : "login"}
                disabled={pending}
            >
                {!signedIn && <Github size={18} aria-hidden="true" />}
                {signedIn ? "Accept invitation" : "Continue with GitHub"}
                {pending && <Spinner />}
            </button>
            {signedIn && (
                <button
                    className="text-button"
                    name="action"
                    value="switch"
                    disabled={pending}
                >
                    Sign in with a different GitHub account
                </button>
            )}
            {ready && (
                <button
                    className="text-button"
                    name="action"
                    value="cancel"
                    disabled={pending}
                >
                    Cancel invitation
                </button>
            )}
        </form>
    );
}
