import { type FormEvent, useId, useState } from "react";
import {
    isExactNotificationRuleNumber,
    isNotificationRuleMessage,
    isNotificationRuleScalar,
    notificationRuleTextLimit,
} from "@/lib/notifications";
import { ApiError, errorMessage, request } from "./api";
import { formatRulePath, type RuleField } from "./notification-rule-fields";
import { ErrorMessage, Spinner } from "./primitives";

export function NotificationRuleForm({
    id,
    eventId,
    fields,
    onCancel,
    onSaved,
    onExpired,
    onPhoneNotifications,
}: {
    id: string;
    eventId: string;
    fields: RuleField[];
    onCancel: () => void;
    onSaved: () => void;
    onExpired: () => void;
    onPhoneNotifications: () => void;
}) {
    const titleId = useId();
    const fieldId = useId();
    const valueId = useId();
    const messageId = useId();
    const hintId = useId();
    const [index, setIndex] = useState(0);
    const [value, setValue] = useState(String(fields[0].value));
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    const [needsPairing, setNeedsPairing] = useState(false);
    const [saving, setSaving] = useState(false);
    const selected = fields[index];
    const valueType = selected.value === null ? "null" : typeof selected.value;

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (saving) return;
        setError("");
        setNeedsPairing(false);
        let expected: unknown;
        try {
            expected = valueType === "string" ? value : JSON.parse(value);
        } catch {
            setError("Enter a valid JSON number.");
            return;
        }
        if (
            !isNotificationRuleScalar(expected) ||
            (expected === null ? "null" : typeof expected) !== valueType ||
            (typeof expected === "number" &&
                !isExactNotificationRuleNumber(value.trim(), expected))
        ) {
            setError(
                valueType === "string"
                    ? "Enter a string of up to 200 characters without control characters."
                    : "Enter a JSON number within the supported precision.",
            );
            return;
        }
        const trimmed = message.trim();
        if (!isNotificationRuleMessage(trimmed)) {
            setError(
                `Enter a notification message of 1 to ${notificationRuleTextLimit} characters.`,
            );
            return;
        }
        setSaving(true);
        try {
            await request(`/api/events/${eventId}/notification-rules`, {
                method: "POST",
                data: { path: selected.path, expected, message: trimmed },
            });
            onSaved();
        } catch (caught) {
            if (caught instanceof ApiError) {
                if (caught.status === 401) onExpired();
                if (caught.status === 409) setNeedsPairing(true);
            }
            setError(errorMessage(caught));
        } finally {
            setSaving(false);
        }
    }

    return (
        <form
            id={id}
            aria-labelledby={titleId}
            className="settings-section notification-rule-form"
            onSubmit={save}
        >
            <h3 id={titleId}>New notification rule</h3>
            <p className="field-hint">
                Notify your phone when a new event on this endpoint has the
                exact JSON value below.
            </p>
            <label htmlFor={fieldId}>JSON field</label>
            <select
                id={fieldId}
                disabled={saving}
                value={index}
                onChange={(event) => {
                    const index = Number(event.target.value);
                    setIndex(index);
                    setValue(String(fields[index].value));
                    setError("");
                }}
            >
                {fields.map(({ path }, index) => (
                    <option key={JSON.stringify(path)} value={index}>
                        {formatRulePath(path)}
                    </option>
                ))}
            </select>
            <label htmlFor={valueId}>Exact value ({valueType})</label>
            {valueType === "boolean" ? (
                <select
                    id={valueId}
                    value={value}
                    disabled={saving}
                    onChange={(event) => setValue(event.target.value)}
                >
                    <option value="true">true</option>
                    <option value="false">false</option>
                </select>
            ) : (
                <input
                    id={valueId}
                    value={value}
                    disabled={saving}
                    readOnly={valueType === "null"}
                    onChange={(event) => setValue(event.target.value)}
                />
            )}
            <label htmlFor={messageId}>Notification message</label>
            <textarea
                id={messageId}
                aria-describedby={hintId}
                value={message}
                disabled={saving}
                onChange={(event) => setMessage(event.target.value)}
                required
            />
            <p id={hintId} className="field-hint">
                Up to {notificationRuleTextLimit} characters. ntfy receives this
                message verbatim. Keep sensitive information out of the message.
            </p>
            {error && <ErrorMessage>{error}</ErrorMessage>}
            <div className="settings-actions">
                <button className="button button-primary" disabled={saving}>
                    {saving && <Spinner />} Save rule
                </button>
                <button
                    type="button"
                    className="button"
                    disabled={saving}
                    onClick={onCancel}
                >
                    Cancel
                </button>
                {needsPairing && (
                    <button
                        type="button"
                        className="text-button"
                        onClick={onPhoneNotifications}
                    >
                        Open phone notifications
                    </button>
                )}
            </div>
        </form>
    );
}
