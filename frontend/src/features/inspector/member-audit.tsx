"use client";

import { recoveryReasons } from "@/lib/recovery-reasons";
import { useResource } from "./data";
import { ErrorMessage, Skeleton } from "./primitives";

const actionLabels: Record<string, string> = {
    organization_created: "Organization created",
    organization_recovered: "Organization administrator recovered",
    organization_recovery_invited: "Organization recovery invitation created",
    initial_invitation_created: "First administrator invited",
    initial_invitation_reissued: "First administrator invitation reissued",
    initial_invitation_accepted: "First administrator accepted",
    member_invitation_created: "Member invited",
    member_invitation_accepted: "Member invitation accepted",
    member_invitation_revoked: "Member invitation revoked",
    member_access_revoked: "Member access revoked",
    member_access_updated: "Member access updated",
    endpoint_created: "Endpoint created",
    endpoint_rotated: "Webhook URL replaced",
    replay_requested: "Replay requested",
    payload_downloaded: "Original payload downloaded",
};

type Entry = {
    id: string;
    actor_id: string;
    action: string;
    resource_id: string;
    occurred_at: string;
    previous_role: string | null;
    new_role: string | null;
    previous_environment_ids: string[] | null;
    new_environment_ids: string[] | null;
    recovery_reason?: keyof typeof recoveryReasons | null;
};

export function MemberAudit({
    organizationId,
    environmentNames,
    onExpired,
}: {
    organizationId: string;
    environmentNames: Map<string, string>;
    onExpired: () => void;
}) {
    const audit = useResource<{ entries: Entry[] }>(
        `/api/organizations/${organizationId}/audit`,
        { interval: 4500, onExpired },
    );
    function scope(ids: string[] | null, role: string | null) {
        if (role === "administrator") return "all environments";
        return ids?.map((id) => environmentNames.get(id) ?? id).join(", ");
    }

    return (
        <section
            className="settings-section"
            aria-label="Organization audit log"
        >
            <div className="settings-actions">
                <button
                    type="button"
                    className="button"
                    onClick={audit.refresh}
                >
                    Refresh audit log
                </button>
            </div>
            {audit.error && (
                <ErrorMessage onRetry={audit.refresh}>
                    {audit.error}
                </ErrorMessage>
            )}
            {!audit.data && audit.loading && (
                <Skeleton label="Loading audit log" />
            )}
            {!audit.error && audit.data?.entries.length === 0 && (
                <p className="field-hint">No audit entries yet.</p>
            )}
            {!audit.error && audit.data && audit.data.entries.length > 0 && (
                <ul className="members-list">
                    {audit.data.entries.map((entry) => (
                        <li className="members-entry" key={entry.id}>
                            <div>
                                <strong>
                                    {actionLabels[entry.action] ?? entry.action}
                                </strong>
                                <p className="field-hint">
                                    Actor {entry.actor_id}
                                </p>
                                <p className="field-hint">
                                    Resource {entry.resource_id}
                                </p>
                                {entry.recovery_reason && (
                                    <p className="field-hint">
                                        {recoveryReasons[entry.recovery_reason]}
                                    </p>
                                )}
                                {entry.action === "member_access_updated" && (
                                    <p className="field-hint">
                                        {entry.previous_role} (
                                        {scope(
                                            entry.previous_environment_ids,
                                            entry.previous_role,
                                        )}
                                        ) → {entry.new_role} (
                                        {scope(
                                            entry.new_environment_ids,
                                            entry.new_role,
                                        )}
                                        )
                                    </p>
                                )}
                            </div>
                            <time
                                className="field-hint"
                                dateTime={entry.occurred_at}
                            >
                                {new Date(entry.occurred_at).toLocaleString()}
                            </time>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
