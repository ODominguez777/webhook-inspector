"use client";

import { Check, Plus } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import type { Endpoint, Environment } from "@/lib/contracts";
import { ApiError, errorMessage, request } from "./api";
import { useResource } from "./data";
import { ErrorMessage, Spinner } from "./primitives";

type EnvironmentsPage = {
    environments: Environment[];
    next_after: string | null;
};

async function loadEnvironments(
    path: string,
    options: { signal: AbortSignal },
) {
    const environments: Environment[] = [];
    let after: string | null = null;
    do {
        const page: EnvironmentsPage = await request(
            after ? `${path}?after=${encodeURIComponent(after)}` : path,
            options,
        );
        environments.push(...page.environments);
        after = page.next_after;
    } while (after);
    return environments;
}

export function useEnvironments(demo: boolean, onExpired: () => void) {
    const resource = useResource(demo ? "" : "/api/environments", {
        load: loadEnvironments,
        onExpired,
    });
    const [added, setAdded] = useState<Environment[]>([]);
    const items = useMemo(() => {
        const known = new Map(resource.data?.map((item) => [item.id, item]));
        for (const entry of added) known.set(entry.id, entry);
        return Array.from(known.values()).sort((left, right) =>
            environmentLabel(left).localeCompare(environmentLabel(right)),
        );
    }, [resource.data, added]);
    return {
        ...resource,
        items,
        add: (entry: Environment) => {
            setAdded((items) => [
                entry,
                ...items.filter((item) => item.id !== entry.id),
            ]);
        },
    };
}

export function environmentLabel(environment: Environment) {
    return `${environment.organization_name} / ${environment.project_name} / ${environment.name}`;
}

export function EnvironmentOptions({
    environments,
}: {
    environments: Environment[];
}) {
    return environments.map((item) => (
        <option key={item.id} value={item.id}>
            {environmentLabel(item)}
        </option>
    ));
}

function CreateEnvironment({
    initial,
    onCreated,
    onCancel,
    onExpired,
}: {
    initial?: Environment;
    onCreated: (environment: Environment) => void;
    onCancel: () => void;
    onExpired: () => void;
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    async function create(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        setError("");
        try {
            const environment = await request<Environment>(
                "/api/environments",
                {
                    method: "POST",
                    data: {
                        organization_name: fields.get("company-name"),
                        project_name: fields.get("app-name"),
                        name: fields.get("environment-name"),
                    },
                },
            );
            onCreated(environment);
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            setError(errorMessage(error));
        } finally {
            setBusy(false);
        }
    }

    return (
        <form className="create-form" onSubmit={create}>
            <label htmlFor="company-name">Company</label>
            <input
                id="company-name"
                name="company-name"
                required
                maxLength={100}
                autoComplete="off"
                defaultValue={initial?.organization_name}
            />
            <label htmlFor="app-name">App</label>
            <input
                id="app-name"
                name="app-name"
                required
                maxLength={100}
                autoComplete="off"
                defaultValue={initial?.project_name}
            />
            <label htmlFor="environment-name">Environment name</label>
            <input
                id="environment-name"
                name="environment-name"
                required
                maxLength={100}
                autoComplete="off"
            />
            {error && <ErrorMessage>{error}</ErrorMessage>}
            <div className="settings-actions">
                <button className="button button-primary" disabled={busy}>
                    {busy ? <Spinner /> : null} Create environment
                </button>
                <button
                    type="button"
                    className="text-button"
                    onClick={onCancel}
                    disabled={busy}
                >
                    Cancel
                </button>
            </div>
        </form>
    );
}

function MoveEndpoint({
    endpoint,
    environments,
    onMoved,
    onExpired,
}: {
    endpoint: Endpoint;
    environments: Environment[];
    onMoved: (environmentId: string) => void;
    onExpired: () => void;
}) {
    const [selection, setSelection] = useState(endpoint.environment_id);
    const [busy, setBusy] = useState(false);
    const [outcome, setOutcome] = useState<{ error?: string; saved?: boolean }>(
        {},
    );
    const known = environments.some(({ id }) => id === endpoint.environment_id);

    async function move(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setBusy(true);
        setOutcome({});
        try {
            await request(`/api/endpoints/${endpoint.id}/environment`, {
                method: "PUT",
                data: { environment_id: selection },
            });
            onMoved(selection);
            setOutcome({ saved: true });
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            setOutcome({ error: errorMessage(error) });
        } finally {
            setBusy(false);
        }
    }

    return (
        <form className="move-form" onSubmit={move}>
            <label htmlFor="endpoint-environment">Endpoint environment</label>
            <select
                id="endpoint-environment"
                value={selection}
                onChange={(event) => {
                    setSelection(event.target.value);
                    setOutcome({});
                }}
                disabled={busy}
                aria-describedby="endpoint-environment-hint"
            >
                {!known && (
                    <option value={endpoint.environment_id}>
                        Current environment
                    </option>
                )}
                <EnvironmentOptions environments={environments} />
            </select>
            <p className="field-hint" id="endpoint-environment-hint">
                The endpoint keeps its webhook URL and carries its captured
                events into the new environment.
            </p>
            {outcome.error && <ErrorMessage>{outcome.error}</ErrorMessage>}
            <div className="settings-actions">
                <button
                    className="button"
                    disabled={busy || selection === endpoint.environment_id}
                >
                    {busy ? <Spinner /> : null} Move endpoint
                </button>
                {outcome.saved && (
                    <span className="inline-success" role="status">
                        <Check size={15} aria-hidden="true" /> Endpoint moved
                    </span>
                )}
            </div>
        </form>
    );
}

export function EnvironmentSettings({
    endpoint,
    environments,
    activeId,
    onMoved,
    onExpired,
}: {
    endpoint?: Endpoint;
    environments: ReturnType<typeof useEnvironments>;
    activeId: string;
    onMoved: (endpointId: string, environmentId: string) => void;
    onExpired: () => void;
}) {
    const [creating, setCreating] = useState(false);
    const [ready, setReady] = useState(false);
    return (
        <section className="settings-section">
            <div className="settings-heading">
                <h3>Environments</h3>
                <button
                    className="button"
                    type="button"
                    onClick={() => {
                        setCreating(true);
                        setReady(false);
                    }}
                    disabled={creating}
                >
                    <Plus size={15} aria-hidden="true" /> New environment
                </button>
            </div>
            {creating && (
                <CreateEnvironment
                    initial={environments.items.find(
                        ({ id }) => id === activeId,
                    )}
                    onCreated={(environment) => {
                        environments.add(environment);
                        setCreating(false);
                        setReady(true);
                    }}
                    onCancel={() => setCreating(false)}
                    onExpired={onExpired}
                />
            )}
            {ready && (
                <p className="inline-success" role="status">
                    Environment ready
                </p>
            )}
            {environments.error && (
                <ErrorMessage onRetry={environments.refresh}>
                    {environments.error}
                </ErrorMessage>
            )}
            {endpoint &&
                (environments.items.length > 0 || environments.data) && (
                    <MoveEndpoint
                        key={endpoint.id}
                        endpoint={endpoint}
                        environments={environments.items}
                        onMoved={(environmentId) =>
                            onMoved(endpoint.id, environmentId)
                        }
                        onExpired={onExpired}
                    />
                )}
        </section>
    );
}
