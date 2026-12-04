"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { CreateOrganization } from "./create-organization";
import { useResource } from "./data";
import { Dialog } from "./dialog";
import { ErrorMessage, Spinner } from "./primitives";

type OwnerOrganization = {
    id: string;
    name: string;
    has_administrator: boolean;
    invitation_pending: boolean;
    reissue_email: string | null;
};

export function OwnerOrganizations({
    invitationEmailEnabled,
    onClose,
    onExpired,
}: {
    invitationEmailEnabled: boolean;
    onClose: () => void;
    onExpired: () => void;
}) {
    const organizations = useResource<OwnerOrganization[]>(
        "/api/installation/organizations",
        { interval: 10000, onExpired },
    );
    const [form, setForm] = useState<
        | "create"
        | {
              name: string;
              email: string;
          }
    >();

    if (form) {
        return (
            <CreateOrganization
                invitationEmailEnabled={invitationEmailEnabled}
                reissueOrganization={form === "create" ? undefined : form}
                onClose={() => {
                    setForm(undefined);
                    organizations.refresh();
                }}
                onExpired={onExpired}
            />
        );
    }

    return (
        <Dialog title="Organizations" onClose={onClose}>
            <div className="dialog-body organization-overview">
                <div className="organization-overview-actions">
                    <button
                        className="button button-primary"
                        type="button"
                        onClick={() => setForm("create")}
                    >
                        <Plus size={16} aria-hidden="true" /> New organization
                    </button>
                </div>
                {organizations.error && (
                    <ErrorMessage onRetry={organizations.refresh}>
                        {organizations.error}
                    </ErrorMessage>
                )}
                {organizations.loading && (
                    <p className="field-hint" role="status">
                        <Spinner /> Loading organizations…
                    </p>
                )}
                {organizations.data?.length === 0 && (
                    <p className="field-hint">No organizations yet.</p>
                )}
                {!!organizations.data?.length && (
                    <ul
                        className="members-list"
                        aria-busy={organizations.loading}
                    >
                        {organizations.data.map((organization) => {
                            const {
                                id,
                                name,
                                reissue_email: email,
                            } = organization;
                            return (
                                <li className="members-entry" key={id}>
                                    <div>
                                        <strong>{name}</strong>
                                        <p className="field-hint">
                                            {organization.has_administrator
                                                ? "Administrator assigned"
                                                : organization.invitation_pending
                                                  ? "Invitation pending"
                                                  : "No administrator"}
                                        </p>
                                    </div>
                                    {email && (
                                        <button
                                            className="button"
                                            type="button"
                                            aria-label={`Reissue link for ${name}`}
                                            disabled={organizations.loading}
                                            onClick={() =>
                                                setForm({ name, email })
                                            }
                                        >
                                            Reissue link
                                        </button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>
        </Dialog>
    );
}
