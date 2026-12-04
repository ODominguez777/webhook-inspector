"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Environment } from "@/lib/contracts";
import { ApiError, errorMessage, request } from "./api";
import { useResource } from "./data";
import { Dialog } from "./dialog";
import {
    InvitationEmailOption,
    InvitationLink,
    type InvitationResult,
    invitationUrl,
} from "./invitation-link";
import { MemberAudit } from "./member-audit";
import { ErrorMessage, Skeleton, Spinner } from "./primitives";

const roleLabels = {
    administrator: "Administrator",
    maintainer: "Maintainer",
    developer: "Developer",
};
type Role = keyof typeof roleLabels;
type Organization = { id: string; name: string };
type Access = {
    id: string;
    email: string | null;
    role: Role;
    environment_ids: string[];
    expires_at: string | null;
};
type MemberDirectory = {
    current_member_id: string;
    members: Access[];
    invitations: Access[];
};
type AccessForm = { mode: "invite" } | { mode: "edit"; member: Access };

export function OrganizationMembers({
    organizations,
    initialOrganizationId,
    environments,
    onClose,
    onExpired,
    invitationEmailEnabled = false,
}: {
    organizations: Organization[];
    initialOrganizationId: string;
    environments: Environment[];
    onClose: () => void;
    onExpired: () => void;
    invitationEmailEnabled?: boolean;
}) {
    const [organizationId, setOrganizationId] = useState(initialOrganizationId);
    const [busy, setBusy] = useState(false);
    const [showAudit, setShowAudit] = useState(false);
    const organization = organizations.find(({ id }) => id === organizationId);
    return (
        <Dialog
            title={showAudit ? "Audit log" : "Members"}
            onClose={onClose}
            closeDisabled={busy}
            wide
        >
            {organization && (
                <div className="dialog-body members-body">
                    <div className="organization-field settings-section">
                        <label htmlFor="members-organization">
                            Organization
                        </label>
                        <select
                            id="members-organization"
                            value={organizationId}
                            disabled={busy}
                            onChange={(event) =>
                                setOrganizationId(event.target.value)
                            }
                        >
                            {organizations.map(({ id, name }) => (
                                <option key={id} value={id}>
                                    {name}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div className="settings-actions">
                        <button
                            type="button"
                            className="button"
                            disabled={busy}
                            onClick={() => setShowAudit(!showAudit)}
                        >
                            {showAudit ? "Back to members" : "View audit log"}
                        </button>
                    </div>
                    {showAudit ? (
                        <MemberAudit
                            key={organizationId}
                            organizationId={organizationId}
                            environmentNames={
                                new Map(
                                    environments
                                        .filter(
                                            (environment) =>
                                                environment.organization_id ===
                                                organizationId,
                                        )
                                        .map(({ id, project_name, name }) => [
                                            id,
                                            `${project_name} / ${name}`,
                                        ]),
                                )
                            }
                            onExpired={onExpired}
                        />
                    ) : (
                        <MemberSettings
                            key={organizationId}
                            organizationId={organizationId}
                            environments={environments.filter(
                                ({ organization_id }) =>
                                    organization_id === organizationId,
                            )}
                            busy={busy}
                            setBusy={setBusy}
                            onExpired={onExpired}
                            invitationEmailEnabled={invitationEmailEnabled}
                        />
                    )}
                </div>
            )}
        </Dialog>
    );
}

function MemberSettings({
    organizationId,
    environments,
    busy,
    setBusy,
    onExpired,
    invitationEmailEnabled,
}: {
    organizationId: string;
    environments: Environment[];
    busy: boolean;
    setBusy: (busy: boolean) => void;
    onExpired: () => void;
    invitationEmailEnabled: boolean;
}) {
    const root = `/api/organizations/${organizationId}`;
    const directory = useResource<MemberDirectory>(`${root}/members`, {
        onExpired,
    });
    const [role, setRole] = useState<Role>("developer");
    const [form, setForm] = useState<AccessForm>();
    const [link, setLink] = useState<InvitationResult & { email: string }>();
    const [confirmation, setConfirmation] = useState<string>();
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const roleField = useRef<HTMLSelectElement>(null);
    const creating = form?.mode === "invite";
    const editing = form?.mode === "edit" ? form.member : undefined;

    useEffect(() => {
        if (editing) roleField.current?.focus();
    }, [editing]);

    function showError(error: unknown) {
        if (error instanceof ApiError && error.status === 401) onExpired();
        setError(errorMessage(error));
    }

    function openForm(next: AccessForm) {
        setRole(next.mode === "edit" ? next.member.role : "developer");
        setConfirmation(undefined);
        setError("");
        setNotice("");
        setForm(next);
    }

    function cancelForm() {
        setForm(undefined);
        setError("");
    }

    async function saveAccess(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const email = String(fields.get("email")).trim();
        const scopes =
            role === "administrator" ? [] : fields.getAll("environment_id");
        setError("");
        setNotice("");
        if (
            role !== "administrator" &&
            (scopes.length === 0 || scopes.length > 50)
        ) {
            setError("Choose between 1 and 50 environments.");
            return;
        }
        setBusy(true);
        try {
            const access = { role, environment_ids: scopes };
            if (editing) {
                await request(`${root}/members/${editing.id}`, {
                    method: "PUT",
                    data: access,
                });
                setNotice("Member access updated.");
            } else {
                const invitation = await request<InvitationResult>(
                    `${root}/invitations`,
                    {
                        method: "POST",
                        data: {
                            email,
                            ...access,
                            ...(fields.has("send_email") && {
                                send_email: true,
                            }),
                        },
                    },
                );
                setLink({ ...invitation, email });
            }
            setForm(undefined);
            directory.refresh();
        } catch (error) {
            showError(error);
            if (editing && error instanceof ApiError && error.status === 404) {
                setForm(undefined);
                directory.refresh();
            }
        } finally {
            setBusy(false);
        }
    }

    async function revoke(entry: Access) {
        const invitation = Boolean(entry.expires_at);
        setBusy(true);
        setError("");
        setNotice("");
        try {
            await request(
                `${root}/${invitation ? "invitations" : "members"}/${entry.id}/revoke`,
                { method: "POST" },
            );
            setConfirmation(undefined);
            if (entry.email === link?.email && invitation) setLink(undefined);
            setNotice(
                invitation ? "Invitation revoked." : "Member access revoked.",
            );
            directory.refresh();
        } catch (error) {
            showError(error);
            if (error instanceof ApiError && error.status === 404) {
                setConfirmation(undefined);
                directory.refresh();
            }
        } finally {
            setBusy(false);
        }
    }

    const labels = new Map(
        environments.map(({ id, name, project_name }) => [
            id,
            `${project_name} / ${name}`,
        ]),
    );
    function rows(entries: Access[]) {
        return (
            <ul className="members-list">
                {entries.map((entry) => {
                    const invitation = Boolean(entry.expires_at);
                    const self =
                        !invitation &&
                        entry.id === directory.data?.current_member_id;
                    const displayName =
                        entry.email ?? (self ? "Your account" : entry.id);
                    const scope =
                        entry.role === "administrator"
                            ? "All environments"
                            : entry.environment_ids
                                  .map((id) => labels.get(id) ?? id)
                                  .join(", ") || "No environments assigned";
                    const action = invitation
                        ? "Revoke invitation"
                        : "Revoke access";
                    return (
                        <li className="members-entry" key={entry.id}>
                            <div>
                                <strong>{displayName}</strong>
                                <p className="field-hint">
                                    {roleLabels[entry.role]} · {scope}
                                </p>
                                {entry.expires_at && (
                                    <p className="field-hint">
                                        Expires{" "}
                                        {new Date(
                                            entry.expires_at,
                                        ).toLocaleString()}
                                    </p>
                                )}
                            </div>
                            {self ? (
                                <span className="field-hint">You</span>
                            ) : confirmation === entry.id ? (
                                <div className="members-entry-actions">
                                    <button
                                        type="button"
                                        className="button"
                                        disabled={busy}
                                        onClick={() =>
                                            setConfirmation(undefined)
                                        }
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="button button-primary"
                                        aria-label={`Confirm revoke for ${displayName}`}
                                        disabled={busy}
                                        onClick={() => void revoke(entry)}
                                    >
                                        Confirm revoke
                                    </button>
                                </div>
                            ) : (
                                <div className="members-entry-actions">
                                    {!invitation && (
                                        <button
                                            type="button"
                                            className="button"
                                            disabled={busy || Boolean(form)}
                                            aria-label={`Edit access for ${displayName}`}
                                            onClick={() =>
                                                openForm({
                                                    mode: "edit",
                                                    member: entry,
                                                })
                                            }
                                        >
                                            Edit access
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="button"
                                        disabled={busy || Boolean(form)}
                                        aria-label={`${action} for ${displayName}`}
                                        onClick={() =>
                                            setConfirmation(entry.id)
                                        }
                                    >
                                        Revoke
                                    </button>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        );
    }

    const accessFields = (
        <>
            <label htmlFor="member-role">Role</label>
            <select
                ref={roleField}
                id="member-role"
                value={role}
                disabled={busy}
                onChange={(event) => setRole(event.target.value as Role)}
            >
                {Object.entries(roleLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                        {label}
                    </option>
                ))}
            </select>
            <p className="field-hint">
                {role === "administrator"
                    ? "Manages the organization and all its environments. Requires MFA."
                    : role === "maintainer"
                      ? "Manages endpoints and replays in selected environments."
                      : "Reads events and delivery history in selected environments."}
            </p>
            <div hidden={role === "administrator"}>
                <fieldset
                    className="members-scopes"
                    disabled={busy || role === "administrator"}
                >
                    <legend>Environments</legend>
                    {environments.length === 0 && (
                        <p className="field-hint">
                            Create an environment to assign this role.
                        </p>
                    )}
                    {Array.from(labels, ([id, name]) => (
                        <label key={id}>
                            <input
                                type="checkbox"
                                name="environment_id"
                                value={id}
                                defaultChecked={editing?.environment_ids.includes(
                                    id,
                                )}
                            />{" "}
                            {name}
                        </label>
                    ))}
                </fieldset>
            </div>
        </>
    );

    function formActions(label: string) {
        return (
            <div className="members-entry-actions">
                <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={cancelForm}
                >
                    Cancel
                </button>
                <button
                    className="button button-primary"
                    disabled={
                        busy ||
                        (role !== "administrator" && environments.length === 0)
                    }
                >
                    {busy && <Spinner />} {label}
                </button>
            </div>
        );
    }

    return (
        <>
            {directory.error && (
                <ErrorMessage onRetry={directory.refresh}>
                    {directory.error}
                </ErrorMessage>
            )}
            {!directory.data && !directory.error && (
                <Skeleton label="Loading members" rows={3} />
            )}
            {directory.data && (
                <>
                    <section className="settings-section members-invite">
                        <div className="settings-heading">
                            <h3>Invite a member</h3>
                            {!creating && !link && (
                                <button
                                    className="button button-primary"
                                    type="button"
                                    disabled={busy || Boolean(editing)}
                                    onClick={() => openForm({ mode: "invite" })}
                                >
                                    New invitation
                                </button>
                            )}
                        </div>
                        {link && (
                            <>
                                <InvitationLink
                                    link={invitationUrl(link.invitation_token)}
                                    recipient={link.email}
                                    emailStatus={link.email_status}
                                />
                                <button
                                    type="button"
                                    className="button"
                                    onClick={() => setLink(undefined)}
                                >
                                    Done
                                </button>
                            </>
                        )}
                        {creating && (
                            <form
                                className="members-form"
                                onSubmit={saveAccess}
                            >
                                <label htmlFor="member-email">
                                    Verified GitHub email
                                </label>
                                <input
                                    id="member-email"
                                    name="email"
                                    type="email"
                                    maxLength={254}
                                    required
                                    disabled={busy}
                                />
                                {accessFields}
                                {invitationEmailEnabled && (
                                    <InvitationEmailOption disabled={busy} />
                                )}
                                {formActions("Create link")}
                            </form>
                        )}
                    </section>
                    {error && <ErrorMessage>{error}</ErrorMessage>}
                    {notice && <p role="status">{notice}</p>}
                    <section className="settings-section">
                        <h3>Active members</h3>
                        {editing && (
                            <form
                                className="members-form"
                                onSubmit={saveAccess}
                            >
                                <p>
                                    Edit access for{" "}
                                    <strong>
                                        {editing.email ?? editing.id}
                                    </strong>
                                </p>
                                {accessFields}
                                {formActions("Save access")}
                            </form>
                        )}
                        {rows(directory.data.members)}
                    </section>
                    <section className="settings-section">
                        <h3>Pending invitations</h3>
                        {directory.data.invitations.length ? (
                            rows(directory.data.invitations)
                        ) : (
                            <p className="field-hint">
                                No pending invitations.
                            </p>
                        )}
                    </section>
                </>
            )}
        </>
    );
}
