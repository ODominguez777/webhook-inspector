"use client";

import {
    Beaker,
    ChevronRight,
    Inbox,
    LogOut,
    RefreshCw,
    Settings2,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
    type KeyboardEvent,
    type MouseEvent,
    useCallback,
    useRef,
    useState,
} from "react";
import { eventUrl, type EventSummary, uuidPattern } from "@/lib/contracts";
import { errorMessage, request } from "./api";
import { useResource } from "./data";
import { Detail } from "./detail";
import { EnvironmentOptions, useEnvironments } from "./environments";
import {
    Brand,
    Empty,
    ErrorMessage,
    Method,
    Skeleton,
    Status,
    Time,
} from "./primitives";
import { Settings } from "./settings";

function useEventPath() {
    const path = usePathname();
    const segment = path.split("/")[2];
    const eventId = uuidPattern.test(segment) ? segment : undefined;
    function follow(event: MouseEvent<HTMLAnchorElement>, href: string) {
        if (
            event.button ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
        )
            return;
        event.preventDefault();
        if (path !== href) window.history.pushState(null, "", href);
    }
    return { path, eventId, follow };
}

export function Inspector({
    demo,
    webhookBase,
}: {
    demo: boolean;
    webhookBase: string;
}) {
    const { path, eventId, follow } = useEventPath();
    const expire = useCallback(() => window.location.replace(path), [path]);
    const environments = useEnvironments(demo, expire);
    const [environmentId, setEnvironmentId] = useState("");
    const events = useResource<{ events: EventSummary[] }>(
        environmentId
            ? `/api/events?environment_id=${encodeURIComponent(environmentId)}`
            : "/api/events",
        { interval: 4500, onExpired: expire },
    );
    const [settings, setSettings] = useState<{ id?: string } | null>(null);
    const [configRevision, setConfigRevision] = useState(0);
    const [loggingOut, setLoggingOut] = useState(false);
    const [logoutError, setLogoutError] = useState("");
    const eventLinks = useRef<(HTMLAnchorElement | null)[]>([]);
    const summaryList = events.data?.events ?? [];
    const selected = eventId ?? summaryList[0]?.id;
    const summary = summaryList.find(({ id }) => id === selected);

    function openSettings(id?: string) {
        if (environments.data) environments.refresh();
        setSettings({ id });
    }

    async function signOut() {
        setLoggingOut(true);
        setLogoutError("");
        try {
            await request("/auth/logout", { method: "POST" });
            window.location.replace("/login");
        } catch (error) {
            setLogoutError(errorMessage(error));
            setLoggingOut(false);
        }
    }

    function focusEvent(
        event: KeyboardEvent<HTMLAnchorElement>,
        index: number,
    ) {
        const last = summaryList.length - 1;
        const target =
            event.key === "ArrowDown"
                ? Math.min(index + 1, last)
                : event.key === "ArrowUp"
                  ? Math.max(index - 1, 0)
                  : event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? last
                      : -1;
        if (target < 0) return;
        event.preventDefault();
        eventLinks.current[target]?.focus();
    }

    return (
        <div className={`workspace${eventId ? " has-event-route" : ""}`}>
            <a href="#main-content" className="skip-link">
                Skip to main content
            </a>
            <header className="topbar">
                <Link
                    className="brand-link"
                    prefetch={false}
                    href="/"
                    onClick={(event) => follow(event, "/")}
                >
                    <Brand />
                </Link>
                <div className="topbar-right">
                    {demo ? (
                        <span className="environment-label">
                            <Beaker size={15} aria-hidden="true" /> Demo mode
                        </span>
                    ) : (
                        <>
                            <button
                                type="button"
                                className="button header-button"
                                aria-label="Endpoint settings"
                                title="Endpoint settings"
                                onClick={() =>
                                    openSettings(summary?.endpoint_id)
                                }
                            >
                                <Settings2 size={16} aria-hidden="true" />{" "}
                                <span>Endpoint settings</span>
                            </button>
                            <button
                                type="button"
                                className="icon-button logout-button"
                                aria-label="Sign out"
                                title="Sign out"
                                disabled={loggingOut}
                                onClick={signOut}
                            >
                                <LogOut size={18} aria-hidden="true" />
                            </button>
                        </>
                    )}
                </div>
            </header>
            {demo && (
                <div className="demo-notice">
                    <Beaker size={15} aria-hidden="true" />
                    <span>
                        Synthetic events. Replays run in your session’s
                        simulator.
                    </span>
                </div>
            )}
            {logoutError && (
                <ErrorMessage onRetry={signOut}>{logoutError}</ErrorMessage>
            )}
            <div className="workspace-columns" id="main-content" tabIndex={-1}>
                <aside
                    className="event-rail"
                    aria-labelledby="event-list-heading"
                >
                    <div className="rail-heading">
                        <span className="rail-icon">
                            <Inbox size={19} aria-hidden="true" />
                        </span>
                        <div>
                            <h2 id="event-list-heading">Event log</h2>
                            <p>
                                {events.data
                                    ? `${summaryList.length} recent ${summaryList.length === 1 ? "request" : "requests"}`
                                    : "Recent requests"}
                            </p>
                        </div>
                        <button
                            type="button"
                            className="icon-button refresh-button"
                            aria-label="Refresh events"
                            title="Refresh events"
                            onClick={events.refresh}
                        >
                            <RefreshCw size={17} aria-hidden="true" />
                        </button>
                    </div>
                    {!demo && (
                        <div className="environment-filter">
                            <label htmlFor="event-environment">
                                Filter by environment
                            </label>
                            <select
                                id="event-environment"
                                value={environmentId}
                                disabled={environments.items.length === 0}
                                onChange={(event) => {
                                    setEnvironmentId(event.target.value);
                                    if (eventId)
                                        window.history.replaceState(
                                            null,
                                            "",
                                            "/",
                                        );
                                }}
                            >
                                <option value="">
                                    {environments.loading &&
                                    environments.items.length === 0
                                        ? "Loading environments…"
                                        : "All environments"}
                                </option>
                                <EnvironmentOptions
                                    environments={environments.items}
                                />
                            </select>
                            {environments.error && (
                                <ErrorMessage onRetry={environments.refresh}>
                                    {environments.error}
                                </ErrorMessage>
                            )}
                        </div>
                    )}
                    <div className="rail-divider">
                        <span>Incoming requests</span>
                        <span>UTC</span>
                    </div>
                    {events.error && (
                        <div className="rail-notice">
                            <ErrorMessage onRetry={events.refresh}>
                                {events.error}
                            </ErrorMessage>
                        </div>
                    )}
                    {events.data ? (
                        summaryList.length > 0 ? (
                            <nav aria-label="Captured events">
                                <ul className="event-list">
                                    {summaryList.map((item, index) => (
                                        <li key={item.id}>
                                            <a
                                                className="event-row"
                                                aria-current={
                                                    selected === item.id
                                                        ? "page"
                                                        : undefined
                                                }
                                                href={eventUrl(item.id)}
                                                ref={(node) => {
                                                    eventLinks.current[index] =
                                                        node;
                                                }}
                                                onKeyDown={(event) =>
                                                    focusEvent(event, index)
                                                }
                                                onClick={(event) =>
                                                    follow(
                                                        event,
                                                        eventUrl(item.id),
                                                    )
                                                }
                                            >
                                                <span className="event-row-line">
                                                    <Method
                                                        method={item.method}
                                                    />
                                                    <Time
                                                        value={item.received_at}
                                                        compact
                                                    />
                                                </span>
                                                <code
                                                    className="event-path"
                                                    title={item.request_path}
                                                >
                                                    {item.request_path}
                                                </code>
                                                <span className="event-row-line">
                                                    <Status
                                                        state={
                                                            item.delivery_state
                                                        }
                                                    />
                                                    <ChevronRight
                                                        size={16}
                                                        aria-hidden="true"
                                                        className="event-chevron"
                                                    />
                                                </span>
                                            </a>
                                        </li>
                                    ))}
                                </ul>
                            </nav>
                        ) : (
                            <div className="rail-empty">
                                {environmentId
                                    ? "No requests captured in this environment."
                                    : "No requests captured yet."}
                            </div>
                        )
                    ) : (
                        !events.error && (
                            <Skeleton label="Loading events" rows={5} />
                        )
                    )}
                    <div className="rail-footer">
                        <span
                            className="connection-dot"
                            data-error={Boolean(events.error)}
                        />
                        {events.error
                            ? "Event list unavailable"
                            : "Refreshes automatically"}
                    </div>
                </aside>
                <main className="inspector-pane" aria-label="Event detail">
                    {selected ? (
                        <Detail
                            key={selected}
                            id={selected}
                            summary={summary}
                            demo={demo}
                            configRevision={configRevision}
                            onBack={() => {
                                if (path !== "/")
                                    window.history.pushState(null, "", "/");
                                queueMicrotask(() =>
                                    eventLinks.current[0]?.focus(),
                                );
                            }}
                            onReplay={events.refresh}
                            onExpired={expire}
                            onSettings={openSettings}
                        />
                    ) : events.data ? (
                        <Empty
                            title="No events captured"
                            action={
                                !demo && (
                                    <button
                                        className="button button-primary"
                                        onClick={() => openSettings()}
                                    >
                                        <Settings2
                                            size={16}
                                            aria-hidden="true"
                                        />{" "}
                                        Set up an endpoint
                                    </button>
                                )
                            }
                        >
                            {environmentId
                                ? "Requests captured by endpoints in this environment will appear here."
                                : "Create an endpoint and send your first webhook. New requests will appear here."}
                        </Empty>
                    ) : events.error ? (
                        <Empty
                            title="Events unavailable"
                            unavailable
                            action={
                                <button
                                    className="button"
                                    onClick={events.refresh}
                                >
                                    <RefreshCw size={15} aria-hidden="true" />{" "}
                                    Retry
                                </button>
                            }
                        >
                            The inspector could not load your captured requests.
                        </Empty>
                    ) : (
                        <div className="detail-loading">
                            <Skeleton label="Loading inspector" rows={5} />
                        </div>
                    )}
                </main>
            </div>
            {settings && !demo && (
                <Settings
                    endpointId={settings.id}
                    environments={environments}
                    environmentId={environmentId}
                    webhookBase={webhookBase}
                    onChanged={() => {
                        setConfigRevision((value) => value + 1);
                        events.refresh();
                    }}
                    onClose={() => setSettings(null)}
                    onExpired={expire}
                />
            )}
        </div>
    );
}
