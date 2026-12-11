import { useState } from "react";
import type { NotificationRule } from "@/lib/notifications";
import { ApiError, errorMessage, request } from "./api";
import { useResource } from "./data";
import { formatRulePath } from "./notification-rule-fields";
import { ErrorMessage, Skeleton, Spinner } from "./primitives";

const path = "/api/notifications/rules";

export function NotificationRules({
    onExpired,
    disabled,
}: {
    onExpired: () => void;
    disabled: boolean;
}) {
    const rules = useResource<NotificationRule[]>(path, { onExpired });
    const [pending, setPending] = useState<string>();
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    async function toggle(rule: NotificationRule) {
        if (pending || disabled || rules.loading) return;
        setPending(rule.id);
        setError("");
        setNotice("");
        try {
            await request(`${path}/${rule.id}`, {
                method: "PUT",
                data: { enabled: !rule.enabled },
            });
            rules.refresh();
            setNotice(rule.enabled ? "Rule paused." : "Rule resumed.");
        } catch (caught) {
            if (caught instanceof ApiError && caught.status === 401)
                onExpired();
            setError(errorMessage(caught));
        } finally {
            setPending(undefined);
        }
    }

    return (
        <section
            className="settings-section"
            aria-busy={rules.loading || Boolean(pending)}
        >
            <h3>Your rules</h3>
            {!rules.data && rules.loading && (
                <Skeleton label="Loading notification rules" rows={1} />
            )}
            {rules.error && (
                <ErrorMessage onRetry={rules.refresh}>
                    {rules.error}
                </ErrorMessage>
            )}
            {rules.data?.length === 0 && (
                <p className="field-hint">
                    Open a captured JSON event to create a notification rule.
                </p>
            )}
            {rules.data && rules.data.length > 0 && (
                <ul className="notification-rule-list">
                    {rules.data.map((rule) => (
                        <li key={rule.id} className="notification-rule-row">
                            <div className="notification-rule-summary">
                                <strong>{rule.message}</strong>
                                <span className="field-hint">
                                    {rule.endpoint_name} ·{" "}
                                    {rule.enabled ? "Active" : "Paused"}
                                </span>
                                <code>
                                    {formatRulePath(rule.path)} ={" "}
                                    {JSON.stringify(rule.expected)}
                                </code>
                            </div>
                            <button
                                className="button"
                                type="button"
                                aria-label={`${rule.enabled ? "Pause" : "Resume"} rule: ${rule.message}`}
                                disabled={
                                    Boolean(pending) ||
                                    disabled ||
                                    rules.loading
                                }
                                onClick={() => void toggle(rule)}
                            >
                                {pending === rule.id && <Spinner />}
                                {rule.enabled ? "Pause" : "Resume"}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {error && <ErrorMessage>{error}</ErrorMessage>}
            <p className={notice ? "inline-success" : "sr-only"} role="status">
                {notice}
            </p>
        </section>
    );
}
