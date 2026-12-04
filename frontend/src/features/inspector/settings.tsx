"use client";

import { Check, Copy, Plus, Settings2 } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import type { Destination, Endpoint } from "@/lib/contracts";
import { ApiError, errorMessage, request } from "./api";
import { useResource } from "./data";
import { Dialog } from "./dialog";
import {
    environmentLabel,
    EnvironmentOptions,
    MoveEndpoint,
    type useEnvironments,
} from "./environments";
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

function ForwardingLoading({ announce = true }: { announce?: boolean }) {
    return (
        <section
            className="settings-section settings-forwarding"
            aria-hidden={announce ? undefined : true}
        >
            <h3>
                <Settings2 size={17} aria-hidden="true" /> Forwarding
            </h3>
            <Skeleton label="Loading destination" rows={4} />
        </section>
    );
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
        <form
            className="settings-section settings-forwarding"
            onSubmit={submit}
        >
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
    const [rotation, setRotation] = useState<{
        previous: string;
        current: string;
    }>();
    const key =
        rotation?.previous === endpoint.ingest_key
            ? rotation.current
            : endpoint.ingest_key;
    const url = key ? webhookUrl(webhookBase, key) : "";
    const [copied, setCopied] = useState(false);
    const [copyNote, setCopyNote] = useState("");
    const [confirmRotation, setConfirmRotation] = useState(false);
    const [rotating, setRotating] = useState(false);
    const [rotationError, setRotationError] = useState("");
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

    async function rotate() {
        setRotating(true);
        setRotationError("");
        try {
            const updated = await request<Endpoint>(
                `/api/endpoints/${endpoint.id}/rotate-key`,
                {
                    method: "POST",
                    data: { current_key: key },
                },
            );
            setRotation({ previous: key, current: updated.ingest_key });
            setCopied(false);
            setCopyNote(
                "Webhook URL replaced. Update your webhook provider with the new URL.",
            );
            setConfirmRotation(false);
            onSaved();
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            setRotationError(errorMessage(error));
        } finally {
            setRotating(false);
        }
    }

    return (
        <>
            <section className="settings-section settings-capture-url">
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
                        {endpoint.ingest_key
                            ? "Set the public webhook origin on the server to generate a capture URL."
                            : "Your membership does not allow viewing the capture URL."}
                    </p>
                )}
            </section>
            {url && (
                <section
                    className="settings-section"
                    aria-label="Webhook URL rotation"
                >
                    {confirmRotation ? (
                        <>
                            <p className="field-hint">
                                The current URL will stop accepting webhooks
                                immediately. Update your provider with the
                                replacement URL.
                            </p>
                            {rotationError && (
                                <ErrorMessage>{rotationError}</ErrorMessage>
                            )}
                            <div className="settings-actions">
                                <button
                                    type="button"
                                    className="button"
                                    disabled={rotating}
                                    onClick={() => setConfirmRotation(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    className="button button-primary"
                                    disabled={rotating}
                                    onClick={rotate}
                                >
                                    {rotating && <Spinner />} Replace URL
                                </button>
                            </div>
                        </>
                    ) : (
                        <button
                            type="button"
                            className="button"
                            onClick={() => {
                                setRotationError("");
                                setConfirmRotation(true);
                            }}
                        >
                            Replace webhook URL
                        </button>
                    )}
                </section>
            )}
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
                !destination.error && <ForwardingLoading />
            )}
        </>
    );
}

export function Settings({
    endpointId,
    endpointScope,
    environments,
    environmentId,
    webhookBase,
    onChanged,
    onClose,
    onExpired,
}: {
    endpointId?: string;
    endpointScope?: string;
    environments: ReturnType<typeof useEnvironments>;
    environmentId: string;
    webhookBase: string;
    onChanged: () => void;
    onClose: () => void;
    onExpired: () => void;
}) {
    const endpointQuery = new URLSearchParams();
    if (endpointScope) endpointQuery.set("environment_id", endpointScope);
    const endpointsPath = endpointScope
        ? `/api/endpoints?${endpointQuery}`
        : "/api/endpoints";
    const endpoints = useResource<{ endpoints: Endpoint[] }>(endpointsPath, {
        onExpired,
    });
    const [selection, setSelection] = useState(endpointId ?? "");
    const [created, setCreated] = useState<Endpoint[]>([]);
    const [moved, setMoved] = useState<Record<string, string>>({});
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
    const active = selection ? all.find(({ id }) => id === selection) : all[0];
    const selected = active && {
        ...active,
        environment_id: moved[active.id] ?? active.environment_id,
    };
    const cursor = later
        ? after
        : first.length === 100
          ? first.at(-1)?.id
          : undefined;
    const scopes = new Map(environments.items.map((item) => [item.id, item]));
    const labels = new Map<string, number>();
    const options = all.map((item) => {
        const scopeId = moved[item.id] ?? item.environment_id;
        const scope = scopes.get(scopeId);
        const label = `${item.name} — ${scope ? environmentLabel(scope) : `Environment ${scopeId}`}`;
        labels.set(label, (labels.get(label) ?? 0) + 1);
        return { id: item.id, label };
    });
    const unresolved = Boolean(selection && !selected);
    const loadingEndpoints = !endpoints.data && !endpoints.error;

    async function loadMore() {
        if (!cursor || loadingMore) return;
        setLoadingMore(true);
        setMoreError("");
        try {
            endpointQuery.set("after", cursor);
            const { endpoints } = await request<{ endpoints: Endpoint[] }>(
                `/api/endpoints?${endpointQuery}`,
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
        const form = new FormData(event.currentTarget);
        const name = form.get("endpoint-name");
        const scope = form.get("new-endpoint-environment");
        setBusy(true);
        setCreateError("");
        try {
            const item = await request<Endpoint>("/api/endpoints", {
                method: "POST",
                data: { name, ...(scope ? { environment_id: scope } : {}) },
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
            <div className="dialog-body endpoint-settings">
                <div className="endpoint-settings-controls">
                    {endpoints.error && (
                        <ErrorMessage onRetry={endpoints.refresh}>
                            {endpoints.error}
                        </ErrorMessage>
                    )}
                    {loadingEndpoints && (
                        <section className="settings-section settings-endpoint-loading">
                            <h3>Capture endpoints</h3>
                            <Skeleton label="Loading endpoints" rows={2} />
                        </section>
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
                                    <input
                                        id="endpoint-name"
                                        name="endpoint-name"
                                        required
                                        maxLength={100}
                                        placeholder="Payments test"
                                        autoComplete="off"
                                    />
                                    <label htmlFor="new-endpoint-environment">
                                        New endpoint environment
                                    </label>
                                    <select
                                        id="new-endpoint-environment"
                                        name="new-endpoint-environment"
                                        defaultValue={environmentId}
                                    >
                                        <option value="">
                                            Unassigned (default)
                                        </option>
                                        <EnvironmentOptions
                                            environments={environments.items}
                                        />
                                    </select>
                                    {createError && (
                                        <ErrorMessage>
                                            {createError}
                                        </ErrorMessage>
                                    )}
                                    <div className="settings-actions">
                                        <button
                                            className="button button-primary"
                                            disabled={busy}
                                        >
                                            {busy ? <Spinner /> : null} Create
                                            endpoint
                                        </button>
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
                                    </div>
                                </form>
                            )}
                            {all.length > 0 ? (
                                <>
                                    <label htmlFor="endpoint-select">
                                        Selected endpoint
                                    </label>
                                    <select
                                        id="endpoint-select"
                                        value={selected?.id ?? ""}
                                        aria-describedby={
                                            unresolved
                                                ? "endpoint-select-hint"
                                                : undefined
                                        }
                                        onChange={(event) =>
                                            setSelection(event.target.value)
                                        }
                                    >
                                        {unresolved && (
                                            <option value="" disabled>
                                                Choose an endpoint
                                            </option>
                                        )}
                                        {options.map(({ id, label }) => (
                                            <option key={id} value={id}>
                                                {(labels.get(label) ?? 0) > 1
                                                    ? `${label} (${id})`
                                                    : label}
                                            </option>
                                        ))}
                                    </select>
                                </>
                            ) : (
                                !creating &&
                                !unresolved && (
                                    <p className="field-hint">
                                        Create an endpoint to get a webhook URL.
                                    </p>
                                )
                            )}
                            {unresolved && (
                                <p
                                    className="field-hint"
                                    id="endpoint-select-hint"
                                >
                                    {cursor
                                        ? "Load more endpoints to find this event’s endpoint. You can also choose an endpoint from this page."
                                        : "This event’s endpoint is unavailable. Choose an endpoint to continue."}
                                </p>
                            )}
                            {moreError && (
                                <ErrorMessage>{moreError}</ErrorMessage>
                            )}
                            {cursor && (
                                <div>
                                    <button
                                        type="button"
                                        className="button"
                                        disabled={loadingMore}
                                        onClick={loadMore}
                                    >
                                        {loadingMore ? <Spinner /> : null} Load
                                        more endpoints
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                    {environments.error && (
                        <ErrorMessage onRetry={environments.refresh}>
                            {environments.error}
                        </ErrorMessage>
                    )}
                    {selected &&
                        (environments.items.length > 0 ||
                            environments.data) && (
                            <section className="settings-section">
                                <MoveEndpoint
                                    key={selected.id}
                                    endpoint={selected}
                                    environments={environments.items}
                                    onMoved={(scope) => {
                                        setMoved((items) => ({
                                            ...items,
                                            [selected.id]: scope,
                                        }));
                                        onChanged();
                                    }}
                                    onExpired={onExpired}
                                />
                            </section>
                        )}
                </div>
                <div className="endpoint-settings-details">
                    {endpointId && loadingEndpoints && (
                        <>
                            <section className="settings-section settings-capture-url">
                                <h3>Webhook URL</h3>
                                <div
                                    className="settings-capture-placeholder"
                                    aria-hidden="true"
                                />
                            </section>
                            <ForwardingLoading announce={false} />
                        </>
                    )}
                    {endpoints.data && all.length === 0 && (
                        <div className="content-empty">
                            <h3>No capture endpoints yet</h3>
                            <p>
                                Add an endpoint to get its webhook URL and
                                configure forwarding.
                            </p>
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
            </div>
        </Dialog>
    );
}
