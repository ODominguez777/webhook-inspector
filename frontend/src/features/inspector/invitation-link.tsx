"use client";

import { Check, Clock3, Copy } from "lucide-react";
import { useId, useRef, useState } from "react";

export type InvitationResult = {
    invitation_token: string;
    email_status?: "submitted" | "failed";
};

export function InvitationEmailOption({ disabled }: { disabled: boolean }) {
    return (
        <label className="invitation-email-option">
            <input type="checkbox" name="send_email" disabled={disabled} />
            Send invitation by email
        </label>
    );
}

export function invitationUrl(token: string) {
    const url = new URL("/invite", window.location.origin);
    url.hash = new URLSearchParams({ token }).toString();
    return url.href;
}

export function InvitationLink({
    link,
    recipient,
    emailStatus,
}: {
    link: string;
    recipient: string;
    emailStatus?: InvitationResult["email_status"];
}) {
    const id = useId();
    const [copyState, setCopyState] = useState<"copied" | "selected">();
    const linkField = useRef<HTMLInputElement>(null);

    async function copyLink() {
        try {
            await navigator.clipboard.writeText(link);
            setCopyState("copied");
        } catch {
            linkField.current?.focus();
            linkField.current?.select();
            setCopyState("selected");
        }
    }

    const copied = copyState === "copied";
    return (
        <>
            <div className="organization-invite-note">
                <Clock3 size={16} aria-hidden="true" />
                <div>
                    <p>Invitation expires in 48 hours</p>
                    <p className="field-hint" id={`${id}-hint`}>
                        {emailStatus === "submitted"
                            ? `The invitation was submitted for delivery to ${recipient}.`
                            : emailStatus === "failed"
                              ? `Email submission could not be confirmed. Copy the link and share it with ${recipient}.`
                              : `Copy the link before closing and share it with ${recipient}.`}
                    </p>
                </div>
            </div>
            <div className="organization-field">
                <label htmlFor={id}>Invitation link</label>
                <div className="copy-field">
                    <input
                        id={id}
                        ref={linkField}
                        readOnly
                        aria-describedby={`${id}-hint`}
                        value={link}
                    />
                    <button
                        className="button organization-copy-button"
                        data-copied={copied || undefined}
                        type="button"
                        onClick={copyLink}
                    >
                        {copied ? (
                            <Check size={16} aria-hidden="true" />
                        ) : (
                            <Copy size={16} aria-hidden="true" />
                        )}
                        {copied ? "Copied" : "Copy link"}
                    </button>
                </div>
                <p
                    className={
                        copyState === "selected" ? "field-hint" : "sr-only"
                    }
                    role="status"
                >
                    {copied
                        ? "Invitation link copied."
                        : copyState === "selected"
                          ? "Link selected. Use your copy shortcut."
                          : ""}
                </p>
            </div>
        </>
    );
}
