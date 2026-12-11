"use client";

import { Copy } from "lucide-react";
import Image from "next/image";
import { useId, useMemo, useRef, useState } from "react";
import { renderSVG } from "uqr";
import {
    type NotificationAction,
    type NotificationEvent,
    type NotificationPreferences,
    notificationEvents,
    pairingCodePattern,
} from "@/lib/notifications";
import { ApiError, errorMessage, request } from "./api";
import { useResource } from "./data";
import { Dialog } from "./dialog";
import { NotificationRules } from "./notification-rules";
import { ErrorMessage, Skeleton, Spinner } from "./primitives";

const path = "/api/notifications";
const ntfyDownload = "https://docs.ntfy.sh/#step-1-get-the-app";

function SetupQr({ value, alt }: { value: string; alt: string }) {
    const src = useMemo(
        () =>
            "data:image/svg+xml," +
            encodeURIComponent(renderSVG(value, { border: 4, ecc: "M" })),
        [value],
    );
    return (
        <Image
            className="ntfy-setup-qr"
            src={src}
            alt={alt}
            width={144}
            height={144}
            unoptimized
        />
    );
}

function TopicDetails({
    server,
    topic,
    paired,
}: {
    server: string;
    topic: string;
    paired: boolean;
}) {
    const id = useId();
    const field = useRef<HTMLInputElement>(null);
    const [copyNote, setCopyNote] = useState("");
    const origin = new URL(server);
    const query = new URLSearchParams({ display: "Webhook Inspector" });
    if (origin.protocol === "http:") query.set("secure", "false");
    const appLink = `ntfy://${origin.host}/${encodeURIComponent(topic)}?${query}`;

    async function copy() {
        try {
            await navigator.clipboard.writeText(topic);
            setCopyNote("Topic copied.");
        } catch {
            field.current?.focus();
            field.current?.select();
            setCopyNote("Topic selected. Use your copy shortcut.");
        }
    }

    return (
        <details className="ntfy-setup" open={!paired}>
            <summary>
                {paired ? "Connect another phone" : "Subscribe on your phone"}
            </summary>
            <div className="ntfy-setup-body">
                <div className="ntfy-setup-card">
                    <SetupQr
                        value={appLink}
                        alt="QR code for subscribing in ntfy"
                    />
                    <div>
                        <h3>Scan on Android</h3>
                        <p className="field-hint">
                            Scan with a camera or QR reader that opens app
                            links, or tap below on your phone.
                        </p>
                        <a className="button" href={appLink}>
                            Open in ntfy
                        </a>
                    </div>
                </div>
                <p className="field-hint">
                    On iPhone or if the scan does not open ntfy, add the topic
                    manually using <strong>{server}</strong>.
                </p>
                <label htmlFor={id}>Topic</label>
                <div className="copy-field">
                    <input id={id} ref={field} value={topic} readOnly />
                    <button className="button" type="button" onClick={copy}>
                        <Copy size={15} aria-hidden="true" /> Copy topic
                    </button>
                </div>
                <p
                    className={copyNote ? "field-hint" : "sr-only"}
                    role="status"
                >
                    {copyNote}
                </p>
            </div>
        </details>
    );
}

export function NotificationSettings({
    onClose,
    onExpired,
}: {
    onClose: () => void;
    onExpired: () => void;
}) {
    const [updated, setUpdated] = useState<NotificationPreferences>();
    const [selection, setSelection] = useState<NotificationEvent[]>();
    const [busy, setBusy] = useState<NotificationAction["action"]>();
    const [code, setCode] = useState("");
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const codeId = useId();
    const eventsId = useId();
    const resource = useResource<NotificationPreferences>(path, { onExpired });
    const settings = updated ?? resource.data;
    const events = selection ?? settings?.events ?? [];

    async function submit(data: NotificationAction) {
        setBusy(data.action);
        setNotice("");
        setError("");
        try {
            const result = await request<NotificationPreferences>(path, {
                method: "POST",
                data,
            });
            setUpdated(result);
            setSelection(undefined);
            setCode("");
            if (data.action === "send_code")
                setNotice("Pairing code sent. Check the ntfy app.");
            if (data.action === "confirm") setNotice("Phone paired.");
            if (data.action === "save")
                setNotice("Notification preferences saved.");
            if (data.action === "disconnect")
                setNotice("Phone notifications disconnected.");
        } catch (caught) {
            if (caught instanceof ApiError && caught.status === 401)
                onExpired();
            setError(errorMessage(caught));
        } finally {
            setBusy(undefined);
        }
    }

    return (
        <Dialog
            title="Phone notifications"
            onClose={onClose}
            closeDisabled={Boolean(busy)}
        >
            <div
                className="dialog-body"
                aria-busy={Boolean(busy) || resource.loading}
            >
                {resource.loading && (
                    <Skeleton label="Loading phone notifications" />
                )}
                {resource.error && (
                    <ErrorMessage onRetry={resource.refresh}>
                        {resource.error}
                    </ErrorMessage>
                )}
                {settings && (
                    <>
                        <p className="field-hint">
                            {settings.requires_account
                                ? settings.topic
                                    ? "Sign in to the private ntfy server in the phone app using the account your beta operator gives you. Then subscribe to your topic below."
                                    : "Create a topic and ask your beta operator to grant your ntfy account access."
                                : "This pilot sends alerts through ntfy. Anyone with the topic can subscribe. Keep it private."}
                        </p>
                        <details className="ntfy-setup">
                            <summary>Get the ntfy app</summary>
                            <div className="ntfy-setup-body">
                                <div className="ntfy-setup-card">
                                    <SetupQr
                                        value={ntfyDownload}
                                        alt="QR code for downloading ntfy"
                                    />
                                    <div>
                                        <h3>Install on your phone</h3>
                                        <p className="field-hint">
                                            Scan for the official Android and
                                            iPhone downloads.
                                        </p>
                                        <a
                                            className="button"
                                            href={ntfyDownload}
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            Download ntfy
                                        </a>
                                    </div>
                                </div>
                            </div>
                        </details>
                        {settings.topic ? (
                            <>
                                <TopicDetails
                                    key={settings.topic}
                                    server={settings.server}
                                    topic={settings.topic}
                                    paired={settings.paired}
                                />
                                {settings.paired ? (
                                    <div
                                        className="settings-section"
                                        role="group"
                                        aria-labelledby={eventsId}
                                    >
                                        <h3 id={eventsId}>
                                            Events to notify you about
                                        </h3>
                                        {notificationEvents.map(
                                            ([key, label]) => (
                                                <label
                                                    key={key}
                                                    className="check-label"
                                                >
                                                    <input
                                                        type="checkbox"
                                                        checked={events.includes(
                                                            key,
                                                        )}
                                                        disabled={Boolean(busy)}
                                                        onChange={(event) => {
                                                            setSelection(
                                                                event.target
                                                                    .checked
                                                                    ? [
                                                                          ...events,
                                                                          key,
                                                                      ]
                                                                    : events.filter(
                                                                          (
                                                                              value,
                                                                          ) =>
                                                                              value !==
                                                                              key,
                                                                      ),
                                                            );
                                                            setNotice("");
                                                        }}
                                                    />
                                                    {label}
                                                </label>
                                            ),
                                        )}
                                        <div className="settings-actions">
                                            <button
                                                type="button"
                                                className="button button-primary"
                                                disabled={
                                                    Boolean(busy) ||
                                                    (events.length ===
                                                        settings.events
                                                            .length &&
                                                        events.every((key) =>
                                                            settings.events.includes(
                                                                key,
                                                            ),
                                                        ))
                                                }
                                                onClick={() =>
                                                    submit({
                                                        action: "save",
                                                        events,
                                                    })
                                                }
                                            >
                                                {busy === "save" && <Spinner />}{" "}
                                                Save events
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    <form
                                        className="settings-section"
                                        onSubmit={(event) => {
                                            event.preventDefault();
                                            if (
                                                !busy &&
                                                pairingCodePattern.test(code)
                                            )
                                                void submit({
                                                    action: "confirm",
                                                    code,
                                                });
                                        }}
                                    >
                                        <h3>Confirm your subscription</h3>
                                        <p className="field-hint">
                                            After subscribing, send a code and
                                            enter the eight characters you
                                            receive.
                                        </p>
                                        <div className="settings-actions">
                                            <button
                                                type="button"
                                                className="button"
                                                disabled={Boolean(busy)}
                                                onClick={() =>
                                                    submit({
                                                        action: "send_code",
                                                    })
                                                }
                                            >
                                                {busy === "send_code" && (
                                                    <Spinner />
                                                )}{" "}
                                                Send pairing code
                                            </button>
                                        </div>
                                        <label htmlFor={codeId}>
                                            Pairing code
                                        </label>
                                        <input
                                            id={codeId}
                                            autoComplete="one-time-code"
                                            spellCheck={false}
                                            value={code}
                                            maxLength={8}
                                            disabled={Boolean(busy)}
                                            onChange={(event) =>
                                                setCode(event.target.value)
                                            }
                                        />
                                        <div className="settings-actions">
                                            <button
                                                className="button button-primary"
                                                disabled={
                                                    Boolean(busy) ||
                                                    !pairingCodePattern.test(
                                                        code,
                                                    )
                                                }
                                            >
                                                {busy === "confirm" && (
                                                    <Spinner />
                                                )}{" "}
                                                Confirm pairing
                                            </button>
                                        </div>
                                    </form>
                                )}
                                {settings.paired && (
                                    <NotificationRules
                                        onExpired={onExpired}
                                        disabled={Boolean(busy)}
                                    />
                                )}
                                <div className="settings-section">
                                    <p className="field-hint">
                                        Disconnecting stops alerts on all
                                        devices using this topic.
                                    </p>
                                    <div className="settings-actions">
                                        <button
                                            type="button"
                                            className="button"
                                            disabled={Boolean(busy)}
                                            onClick={() =>
                                                submit({ action: "disconnect" })
                                            }
                                        >
                                            {busy === "disconnect" && (
                                                <Spinner />
                                            )}{" "}
                                            Disconnect
                                        </button>
                                    </div>
                                </div>
                            </>
                        ) : (
                            <div className="settings-actions">
                                <button
                                    type="button"
                                    className="button button-primary"
                                    disabled={Boolean(busy)}
                                    onClick={() => submit({ action: "create" })}
                                >
                                    {busy === "create" && <Spinner />} Create
                                    topic
                                </button>
                            </div>
                        )}
                    </>
                )}
                {error && <ErrorMessage>{error}</ErrorMessage>}
                <p
                    className={notice ? "inline-success" : "sr-only"}
                    role="status"
                >
                    {notice}
                </p>
            </div>
        </Dialog>
    );
}
