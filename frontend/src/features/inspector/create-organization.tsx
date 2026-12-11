"use client";

import { type FormEvent, useState } from "react";
import { recoveryReasons } from "@/lib/recovery-reasons";
import { ApiError, errorMessage, request } from "./api";
import { Dialog } from "./dialog";
import {
    InvitationEmailOption,
    InvitationLink,
    type InvitationResult,
    invitationUrl,
} from "./invitation-link";
import { ErrorMessage, Spinner } from "./primitives";

const operations = {
    create: {
        title: "New organization",
        action: "Create organization",
        path: "/api/organizations",
    },
    reissue: {
        title: "Reissue first administrator invitation",
        action: "Create replacement link",
        path: "/api/installation/reissue-initial-invitation",
    },
    recover: {
        title: "Recover organization administration",
        action: "Create recovery link",
        path: "/api/installation/recover-organization",
    },
};

export function CreateOrganization({
    onClose,
    onExpired,
    invitationEmailEnabled,
    reissueOrganization,
}: {
    onClose: () => void;
    onExpired: () => void;
    invitationEmailEnabled: boolean;
    reissueOrganization?: { name: string; email: string };
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [invitation, setInvitation] = useState<InvitationResult>();
    const [mode, setMode] = useState<keyof typeof operations>(
        reissueOrganization ? "reissue" : "create",
    );
    const [authorized, setAuthorized] = useState(false);
    const { title, action, path } = operations[mode];
    const recovering = mode === "recover";

    function selectMode(next: keyof typeof operations) {
        setError("");
        setAuthorized(false);
        setMode(next);
    }

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (recovering && !authorized) return;
        const data = new FormData(event.currentTarget);
        setBusy(true);
        setError("");
        try {
            const result = await request<InvitationResult>(path, {
                method: "POST",
                data: {
                    name: data.get("name"),
                    email: data.get("email"),
                    ...(mode === "create" &&
                        data.has("send_email") && { send_email: true }),
                    ...(recovering && {
                        reason: data.get("reason"),
                        representative_authorized: true,
                    }),
                },
            });
            setInvitation(result);
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            setError(errorMessage(error));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog title={title} onClose={onClose} closeDisabled={busy}>
            {invitation ? (
                <div className="dialog-body settings-section organization-dialog-body">
                    <InvitationLink
                        link={invitationUrl(invitation.invitation_token)}
                        recipient={
                            recovering
                                ? "the authorized representative"
                                : "the first administrator"
                        }
                        emailStatus={invitation.email_status}
                    />
                </div>
            ) : (
                <form
                    className="dialog-body settings-section organization-dialog-body"
                    onSubmit={submit}
                >
                    {mode === "reissue" && (
                        <p className="field-hint">
                            {reissueOrganization
                                ? "Check the administrator’s email before replacing this invitation."
                                : "Enter the organization’s name and the verified email of its first administrator."}{" "}
                            A new link replaces the previous one.
                        </p>
                    )}
                    {recovering && (
                        <p className="field-hint">
                            Use this when the organization has no administrator
                            and has authorized a representative to regain
                            access.
                        </p>
                    )}
                    <div className="organization-field">
                        <label htmlFor="new-organization-name">
                            Organization name
                        </label>
                        <input
                            id="new-organization-name"
                            name="name"
                            defaultValue={reissueOrganization?.name}
                            readOnly={Boolean(reissueOrganization)}
                            required
                            maxLength={100}
                            autoComplete="off"
                        />
                    </div>
                    <div className="organization-field">
                        <label htmlFor="new-organization-email">
                            {recovering
                                ? "Representative’s GitHub email"
                                : "First administrator’s email"}
                        </label>
                        <input
                            id="new-organization-email"
                            name="email"
                            type="email"
                            defaultValue={reissueOrganization?.email}
                            required
                            maxLength={254}
                            autoComplete="off"
                            aria-describedby="new-organization-email-hint"
                        />
                        <p
                            className="field-hint"
                            id="new-organization-email-hint"
                        >
                            Use the verified email the administrator signs in
                            with on GitHub.
                        </p>
                    </div>
                    {recovering && (
                        <div className="organization-field">
                            <label htmlFor="recovery-reason">
                                Recovery reason
                            </label>
                            <select
                                id="recovery-reason"
                                name="reason"
                                required
                                defaultValue=""
                            >
                                <option value="" disabled>
                                    Select a reason
                                </option>
                                {Object.entries(recoveryReasons).map(
                                    ([value, label]) => (
                                        <option key={value} value={value}>
                                            {label}
                                        </option>
                                    ),
                                )}
                            </select>
                            <label className="check-label">
                                <input
                                    type="checkbox"
                                    checked={authorized}
                                    onChange={(event) =>
                                        setAuthorized(
                                            event.currentTarget.checked,
                                        )
                                    }
                                    required
                                />
                                The organization authorized this representative.
                            </label>
                        </div>
                    )}
                    {invitationEmailEnabled && mode === "create" && (
                        <InvitationEmailOption disabled={busy} />
                    )}
                    {error && <ErrorMessage>{error}</ErrorMessage>}
                    <div className="settings-actions">
                        {mode === "create" ? (
                            <>
                                <button
                                    type="button"
                                    className="text-button"
                                    disabled={busy}
                                    onClick={() => selectMode("reissue")}
                                >
                                    Reissue a link
                                </button>
                                <button
                                    type="button"
                                    className="text-button"
                                    disabled={busy}
                                    onClick={() => selectMode("recover")}
                                >
                                    Recover an administrator
                                </button>
                            </>
                        ) : reissueOrganization ? (
                            <button
                                type="button"
                                className="text-button"
                                disabled={busy}
                                onClick={onClose}
                            >
                                Cancel
                            </button>
                        ) : (
                            <button
                                type="button"
                                className="text-button"
                                disabled={busy}
                                onClick={() => selectMode("create")}
                            >
                                Back to new organization
                            </button>
                        )}
                        <button
                            className="button button-primary"
                            disabled={busy || (recovering && !authorized)}
                        >
                            {busy && <Spinner />}
                            {action}
                        </button>
                    </div>
                </form>
            )}
        </Dialog>
    );
}
