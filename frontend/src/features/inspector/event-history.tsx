"use client";

import { ChevronDown, ListFilter } from "lucide-react";
import { type FormEvent, useCallback, useState } from "react";
import type { Endpoint, Environment, EventSummary } from "@/lib/contracts";
import { request } from "./api";
import { useResource } from "./data";
import { environmentLabel } from "./environments";
import { ErrorMessage } from "./primitives";

export const emptyHistoryFilters = {
    organizationId: "",
    projectId: "",
    endpointId: "",
    from: "",
    through: "",
};
type HistoryFilterValues = typeof emptyHistoryFilters;
type EventPage = { events: EventSummary[]; next_before?: string | null };
type Organization = { id: string; name: string };

export function filterHistoryEnvironments(
    environments: Environment[],
    { organizationId, projectId }: HistoryFilterValues,
) {
    if (!organizationId && !projectId) return environments;
    return environments.filter(
        ({ organization_id, project_id }) =>
            (!organizationId || organization_id === organizationId) &&
            (!projectId || project_id === projectId),
    );
}

export function useEventHistory(
    environmentId: string,
    filters: HistoryFilterValues,
    depth: number,
    onExpired: () => void,
) {
    const query = new URLSearchParams();
    if (filters.organizationId)
        query.set("organization_id", filters.organizationId);
    if (filters.projectId) query.set("project_id", filters.projectId);
    if (environmentId) query.set("environment_id", environmentId);
    if (filters.endpointId) query.set("endpoint_id", filters.endpointId);
    if (filters.from)
        query.set("received_from", `${filters.from}T00:00:00.000Z`);
    if (filters.through) {
        const end = new Date(`${filters.through}T00:00:00.000Z`);
        end.setUTCDate(end.getUTCDate() + 1);
        query.set("received_before", end.toISOString());
    }
    const path = query.size ? `/api/events?${query}` : "/api/events";
    const load = useCallback(
        async (path: string, options: { signal: AbortSignal }) => {
            const events = new Map<string, EventSummary>();
            let cursor: string | null = null;
            const seen = new Set<string>();
            // Rebuild the same depth so polling cannot open a gap between pages.
            for (let page = 0; page < depth; page += 1) {
                const url: string = cursor
                    ? `${path}${path.includes("?") ? "&" : "?"}before=${encodeURIComponent(cursor)}`
                    : path;
                const result = await request<EventPage>(url, options);
                for (const item of result.events) {
                    if (!events.has(item.id)) events.set(item.id, item);
                }
                cursor = result.next_before ?? null;
                if (!cursor) break;
                if (seen.has(cursor)) {
                    cursor = null;
                    break;
                }
                seen.add(cursor);
            }
            return { events: [...events.values()], next_before: cursor };
        },
        [depth],
    );
    return useResource(path, {
        interval: 4500,
        revision: depth,
        load,
        onExpired,
    });
}

async function loadEndpointChoices(
    path: string,
    options: { signal: AbortSignal },
) {
    const choices = new Map<
        string,
        Pick<Endpoint, "id" | "name" | "environment_id">
    >();
    const seen = new Set<string>();
    let after: string | undefined;
    do {
        const page: { endpoints: Endpoint[] } = await request(
            after
                ? `${path}${path.includes("?") ? "&" : "?"}after=${encodeURIComponent(after)}`
                : path,
            options,
        );
        for (const { id, name, environment_id } of page.endpoints) {
            choices.set(id, { id, name, environment_id });
        }
        after =
            page.endpoints.length === 100
                ? page.endpoints.at(-1)?.id
                : undefined;
        if (!after || seen.has(after)) break;
        seen.add(after);
    } while (after);
    return [...choices.values()];
}

export function EventHistoryFilters({
    environmentId,
    environments,
    organizations,
    revision,
    filters,
    onApply,
    onExpired,
}: {
    environmentId: string;
    environments: Environment[];
    organizations: Organization[];
    revision: number;
    filters: HistoryFilterValues;
    onApply: (value: HistoryFilterValues) => void;
    onExpired: () => void;
}) {
    const [opened, setOpened] = useState(false);
    const [draft, setDraft] = useState(filters);
    const [rangeError, setRangeError] = useState("");
    const organizationNames = new Map(
        organizations.map(({ id, name }) => [id, name]),
    );
    const projects = new Map<string, Environment>();
    for (const environment of environments) {
        organizationNames.set(
            environment.organization_id,
            environment.organization_name,
        );
        projects.set(environment.project_id, environment);
    }
    const scopedEnvironments = filterHistoryEnvironments(environments, draft);
    const scopedEnvironmentId = scopedEnvironments.some(
        ({ id }) => id === environmentId,
    )
        ? environmentId
        : "";
    const endpoints = useResource(
        !opened
            ? ""
            : scopedEnvironmentId
              ? `/api/endpoints?environment_id=${encodeURIComponent(scopedEnvironmentId)}`
              : "/api/endpoints",
        { revision, load: loadEndpointChoices, onExpired },
    );
    const count = Object.values(filters).filter(Boolean).length;
    const labels = new Map(
        scopedEnvironments.map((env) => [env.id, environmentLabel(env)]),
    );

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (draft.from && draft.through && draft.from > draft.through) {
            setRangeError(
                "The start date must be before or the same as the end date.",
            );
            return;
        }
        setRangeError("");
        onApply(draft);
    }

    return (
        <details
            className="event-filters"
            onToggle={(event) => {
                if (event.currentTarget.open) setOpened(true);
            }}
        >
            <summary>
                <ListFilter size={15} aria-hidden="true" />
                <span>History filters</span>
                {count > 0 && (
                    <span
                        className="event-filter-count"
                        aria-label={`${count} applied`}
                    >
                        {count}
                    </span>
                )}
                <ChevronDown size={15} aria-hidden="true" />
            </summary>
            <form onSubmit={submit} className="event-filter-form">
                <label htmlFor="event-organization">Organization</label>
                <select
                    id="event-organization"
                    value={draft.organizationId}
                    onChange={(event) => {
                        const organizationId = event.target.value;
                        const projectId =
                            !organizationId ||
                            projects.get(draft.projectId)?.organization_id ===
                                organizationId
                                ? draft.projectId
                                : "";
                        setDraft({
                            ...draft,
                            organizationId,
                            projectId,
                            endpointId: "",
                        });
                    }}
                >
                    <option value="">All organizations</option>
                    {Array.from(organizationNames, ([id, name]) => (
                        <option key={id} value={id}>
                            {name}
                        </option>
                    ))}
                </select>
                <label htmlFor="event-project">Project</label>
                <select
                    id="event-project"
                    value={draft.projectId}
                    onChange={(event) =>
                        setDraft({
                            ...draft,
                            projectId: event.target.value,
                            endpointId: "",
                        })
                    }
                >
                    <option value="">All projects</option>
                    {Array.from(projects.values())
                        .filter(
                            ({ organization_id }) =>
                                !draft.organizationId ||
                                organization_id === draft.organizationId,
                        )
                        .map(
                            ({
                                project_id,
                                project_name,
                                organization_name,
                            }) => (
                                <option key={project_id} value={project_id}>
                                    {draft.organizationId ||
                                    organizationNames.size < 2
                                        ? project_name
                                        : `${organization_name} / ${project_name}`}
                                </option>
                            ),
                        )}
                </select>
                <label htmlFor="event-endpoint">Endpoint</label>
                <select
                    id="event-endpoint"
                    value={draft.endpointId}
                    disabled={!endpoints.data}
                    onChange={(event) =>
                        setDraft({ ...draft, endpointId: event.target.value })
                    }
                >
                    <option value="">
                        {endpoints.loading && !endpoints.data
                            ? "Loading endpoints…"
                            : "All endpoints"}
                    </option>
                    {endpoints.data
                        ?.filter(
                            ({ environment_id }) =>
                                (!draft.organizationId && !draft.projectId) ||
                                labels.has(environment_id),
                        )
                        .map(({ id, name, environment_id }) => ({
                            id,
                            label:
                                scopedEnvironmentId ||
                                !labels.has(environment_id)
                                    ? name
                                    : `${name} — ${labels.get(environment_id)}`,
                        }))
                        .sort((left, right) =>
                            left.label.localeCompare(right.label),
                        )
                        .map(({ id, label }) => (
                            <option key={id} value={id}>
                                {label}
                            </option>
                        ))}
                </select>
                {endpoints.error && (
                    <ErrorMessage onRetry={endpoints.refresh}>
                        {endpoints.error}
                    </ErrorMessage>
                )}
                <div className="event-filter-dates">
                    <div>
                        <label htmlFor="event-date-from">From date (UTC)</label>
                        <input
                            type="date"
                            id="event-date-from"
                            min="0001-01-01"
                            max="9999-12-31"
                            value={draft.from}
                            onChange={(event) =>
                                setDraft({ ...draft, from: event.target.value })
                            }
                        />
                    </div>
                    <div>
                        <label htmlFor="event-date-through">
                            Through date (UTC)
                        </label>
                        <input
                            type="date"
                            id="event-date-through"
                            min="0001-01-01"
                            max="9999-12-30"
                            value={draft.through}
                            onChange={(event) =>
                                setDraft({
                                    ...draft,
                                    through: event.target.value,
                                })
                            }
                        />
                    </div>
                </div>
                {rangeError && <ErrorMessage>{rangeError}</ErrorMessage>}
                <div className="event-filter-actions">
                    <button className="button button-primary" type="submit">
                        Apply filters
                    </button>
                    <button
                        className="button"
                        type="button"
                        onClick={() => {
                            setDraft(emptyHistoryFilters);
                            setRangeError("");
                            onApply(emptyHistoryFilters);
                        }}
                    >
                        Clear filters
                    </button>
                </div>
            </form>
        </details>
    );
}
