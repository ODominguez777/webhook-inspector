"use client";

import { Check, Copy, Plus, Settings2 } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import type { Destination, Endpoint } from "@/lib/contracts";
import { ApiError, errorMessage, request } from "./api";
import { useResource } from "./data";
import { Dialog } from "./dialog";
import { ErrorMessage, Skeleton, Spinner } from "./primitives";

function webhookUrl(base: string, key: string): string {
    if (!base) return "";
    try {
        const parsed = new URL(base);
        if (
            (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
            parsed.username ||
            parsed.password
        )
            return "";
        return `${parsed.origin}/webhooks/${encodeURIComponent(key)}`;
    } catch {
        return "";
    }
}

function DestinationForm({
    id,
    initial,
    onSaved,
    onExpired,
}: {
    id: string;
    initial: Destination | null;
    onSaved: () => void;
    onExpired: () => void;
}) {
    const [previous, setPrevious] = useState(initial);
    const [url, setUrl] = useState(initial?.url ?? "");
    const [enabled, setEnabled] = useState(initial?.enabled ?? false);
    const [saving, setSaving] = useState(false);
    const [outcome, setOutcome] = useState<{ error?: string; saved?: boolean }>(
        {},
    );
    const unchanged =
        url === (previous?.url ?? "") &&
        enabled === (previous?.enabled ?? false);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setSaving(true);
        setOutcome({});
        try {
            const response = await request<{ destination: Destination }>(
                `/api/endpoints/${id}/destination`,
                {
                    method: "PUT",
                    data: { url: url.trim(), enabled },
                },
            );
            setUrl(response.destination.url);
            setEnabled(response.destination.enabled);
            setPrevious(response.destination);
            setOutcome({ saved: true });
            onSaved();
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            setOutcome({ error: errorMessage(error) });
        } finally {
            setSaving(false);
        }
    }

    return (
        <form className="settings-section" onSubmit={submit}>
            <h3>
                <Settings2 size={17} aria-hidden="true" /> Forwarding
            </h3>
            <label htmlFor="destination-url">Destination URL</label>
            <input
                id="destination-url"
                type="url"
                placeholder="https://api.example.com/webhooks"
                required
                value={url}
                onChange={(event) => {
                    setUrl(event.target.value);
                    setOutcome({});
                }}
            />
            <label className="check-label">
                <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(event) => {
                        setEnabled(event.target.checked);
                        setOutcome({});
                    }}
                />{" "}
                Enable forwarding
            </label>
            <p className="field-hint">
                When disabled, incoming webhooks are captured without delivery.
            </p>
            {outcome.error && <ErrorMessage>{outcome.error}</ErrorMessage>}
            <div className="settings-actions">
                <button
                    className="button button-primary"
                    disabled={saving || unchanged || outcome.saved}
                >
                    {saving ? <Spinner /> : null} Save destination
                </button>
                {outcome.saved && (
                    <span className="inline-success" role="status">
                        <Check size={15} aria-hidden="true" /> Saved
                    </span>
                )}
            </div>
        </form>
    );
}

function EndpointDetails({
    endpoint,
    webhookBase,
    onSaved,
    onExpired,
}: {
    endpoint: Endpoint;
    webhookBase: string;
    onSaved: () => void;
    onExpired: () => void;
}) {
    const destination = useResource<{ destination: Destination | null }>(
        `/api/endpoints/${endpoint.id}/destination`,
        { onExpired },
    );
    const url = webhookUrl(webhookBase, endpoint.ingest_key);
    const [copied, setCopied] = useState(false);
    const [copyNote, setCopyNote] = useState("");
    const urlField = useRef<HTMLInputElement>(null);

    async function copy() {
        try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setCopyNote("Webhook URL copied.");
        } catch {
            urlField.current?.focus();
            urlField.current?.select();
            setCopyNote("Webhook URL selected. Press your copy shortcut.");
        }
    }

    return (
        <>
            <section className="settings-section">
                <h3>Webhook URL</h3>
                {url ? (
                    <>
                        <label htmlFor="webhook-url" className="sr-only">
                            Webhook URL
                        </label>
                        <div className="copy-field">
                            <input
                                id="webhook-url"
                                ref={urlField}
                                value={url}
                                readOnly
                                autoComplete="off"
                                spellCheck={false}
                            />
                            <button
                                type="button"
                                className="button"
                                onClick={copy}
                            >
                                {copied ? (
                                    <Check size={16} aria-hidden="true" />
                                ) : (
                                    <Copy size={16} aria-hidden="true" />
                                )}{" "}
                                {copied ? "Copied" : "Copy URL"}
                            </button>
                        </div>
                        <p className="field-hint">
                            Treat this URL as a secret. Anyone with it can
                            submit webhooks.
                        </p>
                        <p className="sr-only" role="status">
                            {copyNote}
                        </p>
                    </>
                ) : (
                    <p className="field-hint">
                        Set the public webhook origin on the server to generate
                        a capture URL.
                    </p>
                )}
            </section>
            {destination.error && (
                <ErrorMessage onRetry={destination.refresh}>
                    {destination.error}
                </ErrorMessage>
            )}
            {destination.data ? (
                <DestinationForm
                    id={endpoint.id}
                    initial={destination.data.destination}
                    onSaved={onSaved}
                    onExpired={onExpired}
                />
            ) : (
                !destination.error && (
                    <Skeleton label="Loading destination" rows={2} />
                )
            )}
        </>
    );
}

export function Settings({
    endpointId,
    webhookBase,
    onChanged,
    onClose,
    onExpired,
}: {
    endpointId?: string;
    webhookBase: string;
    onChanged: () => void;
    onClose: () => void;
    onExpired: () => void;
}) {
    const endpoints = useResource<{ endpoints: Endpoint[] }>("/api/endpoints", {
        onExpired,
    });
    const [selection, setSelection] = useState(endpointId ?? "");
    const [created, setCreated] = useState<Endpoint[]>([]);
    const [creating, setCreating] = useState(false);
    const [createError, setCreateError] = useState("");
    const [busy, setBusy] = useState(false);
    const [later, setLater] = useState<Endpoint[] | null>(null);
    const [after, setAfter] = useState<string>();
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreError, setMoreError] = useState("");
    const first = endpoints.data?.endpoints ?? [];
    const known = [...first, ...(later ?? [])];
    const all = [
        ...created.filter((item) => !known.some(({ id }) => id === item.id)),
        ...known,
    ];
    const selected = all.find(({ id }) => id === selection) ?? all[0];
    const cursor = later
        ? after
        : first.length === 100
          ? first.at(-1)?.id
          : undefined;

    async function loadMore() {
        if (!cursor || loadingMore) return;
        setLoadingMore(true);
        setMoreError("");
        try {
            const { endpoints } = await request<{ endpoints: Endpoint[] }>(
                `/api/endpoints?after=${cursor}`,
            );
            setLater((items) => [...(items ?? []), ...endpoints]);
            setAfter(
                endpoints.length === 100 ? endpoints.at(-1)?.id : undefined,
            );
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            setMoreError(errorMessage(error));
        } finally {
            setLoadingMore(false);
        }
    }

    async function create(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const name = new FormData(event.currentTarget).get("endpoint-name");
        setBusy(true);
        setCreateError("");
        try {
            const item = await request<Endpoint>("/api/endpoints", {
                method: "POST",
                data: { name },
            });
            setCreated((items) => [item, ...items]);
            setSelection(item.id);
            setCreating(false);
            onChanged();
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            setCreateError(errorMessage(error));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog title="Endpoint settings" onClose={onClose} wide>
            <div className="dialog-body">
                {endpoints.error && (
                    <ErrorMessage onRetry={endpoints.refresh}>
                        {endpoints.error}
                    </ErrorMessage>
                )}
                {!endpoints.data && !endpoints.error && (
                    <Skeleton label="Loading endpoints" rows={2} />
                )}
                {endpoints.data && (
                    <div className="settings-section">
                        <div className="settings-heading">
                            <h3>Capture endpoints</h3>
                            <button
                                className="button"
                                type="button"
                                onClick={() => setCreating(true)}
                                disabled={creating}
                            >
                                <Plus size={15} aria-hidden="true" /> New
                                endpoint
                            </button>
                        </div>
                        {creating && (
                            <form className="create-form" onSubmit={create}>
                                <label htmlFor="endpoint-name">
                                    Endpoint name
                                </label>
                                <div className="copy-field">
                                    <input
                                        id="endpoint-name"
                                        name="endpoint-name"
                                        required
                                        maxLength={100}
                                        placeholder="Payments test"
                                        autoComplete="off"
                                    />
                                    <button
                                        className="button button-primary"
                                        disabled={busy}
                                    >
                                        {busy ? <Spinner /> : null} Create
                                        endpoint
                                    </button>
                                </div>
                                <button
                                    type="button"
                                    className="text-button"
                                    onClick={() => {
                                        setCreating(false);
                                        setCreateError("");
                                    }}
                                    disabled={busy}
                                >
                                    Cancel
                                </button>
                                {createError && (
                                    <ErrorMessage>{createError}</ErrorMessage>
                                )}
                            </form>
                        )}
                        {selected ? (
                            <>
                                <label htmlFor="endpoint-select">
                                    Selected endpoint
                                </label>
                                <select
                                    id="endpoint-select"
                                    value={selected.id}
                                    onChange={(event) =>
                                        setSelection(event.target.value)
                                    }
                                >
                                    {all.map((endpoint) => (
                                        <option
                                            key={endpoint.id}
                                            value={endpoint.id}
                                        >
                                            {endpoint.name}
                                        </option>
                                    ))}
                                </select>
                            </>
                        ) : (
                            !creating && (
                                <p className="field-hint">
                                    Create an endpoint to get a webhook URL.
                                </p>
                            )
                        )}
                        {moreError && <ErrorMessage>{moreError}</ErrorMessage>}
                        {cursor && (
                            <div>
                                <button
                                    type="button"
                                    className="button"
                                    disabled={loadingMore}
                                    onClick={loadMore}
                                >
                                    {loadingMore ? <Spinner /> : null} Load more
                                    endpoints
                                </button>
                            </div>
                        )}
                    </div>
                )}
                {selected && (
                    <EndpointDetails
                        key={selected.id}
                        endpoint={selected}
                        webhookBase={webhookBase}
                        onSaved={onChanged}
                        onExpired={onExpired}
                    />
                )}
            </div>
        </Dialog>
    );
}
