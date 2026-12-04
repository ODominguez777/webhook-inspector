"use client";

import { Check, Plus } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import type { Endpoint, Environment } from "@/lib/contracts";
import { ApiError, errorMessage, request } from "./api";
import { useResource } from "./data";
import { Dialog } from "./dialog";
import { ErrorMessage, Spinner } from "./primitives";

type Organization = { id: string; name: string };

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
    organizationName,
    organizations,
    items,
    onCreated,
    onCancel,
    onExpired,
}: {
    initial?: Environment;
    organizationName?: string;
    organizations?: Organization[];
    items: Environment[];
    onCreated: (environment: Environment) => void;
    onCancel: () => void;
    onExpired: () => void;
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    async function create(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const company = String(fields.get("company-name") ?? "").trim();
        const project = String(fields.get("app-name") ?? "").trim();
        if (
            !initial &&
            items.some(
                (item) =>
                    item.organization_name === company &&
                    item.project_name === project,
            )
        ) {
            setError(
                "This project already exists. Use Add environment on that project.",
            );
            return;
        }
        setBusy(true);
        setError("");
        try {
            const environment = await request<Environment>(
                "/api/environments",
                {
                    method: "POST",
                    data: {
                        organization_name: company,
                        project_name: project,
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
            <h3>{initial ? "New environment" : "New project"}</h3>
            <label htmlFor="company-name">Company</label>
            {organizations && !initial ? (
                <select
                    id="company-name"
                    name="company-name"
                    required
                    defaultValue={organizationName ?? ""}
                >
                    <option value="" disabled>
                        Choose an organization
                    </option>
                    {organizations.map(({ id, name }) => (
                        <option key={id} value={name}>
                            {name}
                        </option>
                    ))}
                </select>
            ) : (
                <input
                    id="company-name"
                    name="company-name"
                    required
                    maxLength={100}
                    autoComplete="off"
                    readOnly={Boolean(initial)}
                    defaultValue={
                        initial?.organization_name ?? organizationName
                    }
                />
            )}
            <label htmlFor="app-name">Project name</label>
            <input
                id="app-name"
                name="app-name"
                required
                maxLength={100}
                autoComplete="off"
                readOnly={Boolean(initial)}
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
                    {busy ? <Spinner /> : null}{" "}
                    {initial ? "Create environment" : "Create project"}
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

export function MoveEndpoint({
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

export function ProjectEnvironmentSettings({
    environments,
    organizationName,
    organizations,
    startCreating,
    onClose,
    onExpired,
}: {
    environments: ReturnType<typeof useEnvironments>;
    organizationName?: string;
    organizations?: Organization[];
    startCreating: boolean;
    onClose: () => void;
    onExpired: () => void;
}) {
    const [form, setForm] = useState<{ initial?: Environment } | null>(
        startCreating ? {} : null,
    );
    const [notice, setNotice] = useState("");
    const managed = organizations && new Set(organizations.map(({ id }) => id));
    const items = managed
        ? environments.items.filter(({ organization_id }) =>
              managed.has(organization_id),
          )
        : environments.items;
    const projects = new Map<string, Environment[]>();
    for (const item of items) {
        const project = projects.get(item.project_id);
        if (project) project.push(item);
        else projects.set(item.project_id, [item]);
    }

    return (
        <Dialog title="Projects & environments" onClose={onClose}>
            <div className="dialog-body settings-section organization-dialog-body">
                {form ? (
                    <CreateEnvironment
                        initial={form.initial}
                        organizationName={organizationName}
                        organizations={organizations}
                        items={items}
                        onCreated={(environment) => {
                            environments.add(environment);
                            setNotice(
                                form.initial
                                    ? "Environment created"
                                    : "Project created",
                            );
                            setForm(null);
                        }}
                        onCancel={() => setForm(null)}
                        onExpired={onExpired}
                    />
                ) : (
                    <>
                        {notice && (
                            <p className="inline-success" role="status">
                                <Check size={15} aria-hidden="true" /> {notice}
                            </p>
                        )}
                        {environments.error ? (
                            <ErrorMessage onRetry={environments.refresh}>
                                {environments.error}
                            </ErrorMessage>
                        ) : environments.loading && !environments.data ? (
                            <p className="field-hint" role="status">
                                Loading projects…
                            </p>
                        ) : projects.size === 0 ? (
                            <p className="field-hint">
                                Create a project with its first environment.
                            </p>
                        ) : (
                            <ul className="project-list">
                                {Array.from(projects, ([id, entries]) => {
                                    const [project] = entries;
                                    return (
                                        <li key={id}>
                                            <div className="settings-heading">
                                                <div>
                                                    <h3>
                                                        {project.project_name}
                                                    </h3>
                                                    <span className="field-hint">
                                                        {
                                                            project.organization_name
                                                        }
                                                    </span>
                                                </div>
                                                <button
                                                    className="button"
                                                    type="button"
                                                    onClick={() => {
                                                        setNotice("");
                                                        setForm({
                                                            initial: project,
                                                        });
                                                    }}
                                                >
                                                    Add environment
                                                </button>
                                            </div>
                                            <ul className="project-environments">
                                                {entries.map(({ id, name }) => (
                                                    <li key={id}>{name}</li>
                                                ))}
                                            </ul>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        <div className="settings-actions">
                            <button
                                className="button button-primary"
                                type="button"
                                onClick={() => {
                                    setNotice("");
                                    setForm({});
                                }}
                            >
                                <Plus size={15} aria-hidden="true" /> New
                                project
                            </button>
                        </div>
                    </>
                )}
            </div>
        </Dialog>
    );
}
