"use client";

import {
    Beaker,
    Bell,
    Building2,
    ChevronRight,
    Inbox,
    LogOut,
    RefreshCw,
    Settings2,
    UserRound,
    Users,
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
import { type Endpoint, eventUrl, uuidPattern } from "@/lib/contracts";
import { errorMessage, request } from "./api";
import { useResource } from "./data";
import { Detail } from "./detail";
import { EnvironmentFilter } from "./environment-filter";
import { ProjectEnvironmentSettings, useEnvironments } from "./environments";
import {
    emptyHistoryFilters,
    EventHistoryFilters,
    filterHistoryEnvironments,
    useEventHistory,
} from "./event-history";
import { OrganizationMembers } from "./members";
import { NotificationSettings } from "./notifications";
import { OwnerOrganizations } from "./owner-organizations";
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
    individual,
    invitationEmailEnabled,
    notificationsEnabled,
    canSetUpEmailLogin,
    webhookBase,
}: {
    demo: boolean;
    individual: boolean;
    invitationEmailEnabled: boolean;
    notificationsEnabled: boolean;
    canSetUpEmailLogin: boolean;
    webhookBase: string;
}) {
    const { path, eventId, follow } = useEventPath();
    const expire = useCallback(() => window.location.replace(path), [path]);
    const installation = useResource<{
        can_create_organization: boolean;
        organizations: {
            id: string;
            name: string;
            can_manage_projects: boolean;
        }[];
    }>(individual ? "/api/installation" : "", { onExpired: expire });
    const environments = useEnvironments(demo, expire);
    const [environmentId, setEnvironmentId] = useState("");
    const [historyFilters, setHistoryFilters] = useState(emptyHistoryFilters);
    const [eventPageDepth, setEventPageDepth] = useState(1);
    const hasHistoryFilters = Object.values(historyFilters).some(Boolean);
    const organizations = installation.data?.organizations ?? [];
    const manageableOrganizations = organizations.filter(
        ({ can_manage_projects }) => can_manage_projects,
    );
    const canManageProjects =
        !demo && (!individual || manageableOrganizations.length > 0);
    const historyEnvironments = filterHistoryEnvironments(
        environments.items,
        historyFilters,
    );
    const activeOrganization =
        historyEnvironments.find(({ id }) => id === environmentId)
            ?.organization_name ??
        organizations.find(({ id }) => id === historyFilters.organizationId)
            ?.name ??
        (historyFilters.organizationId || historyFilters.projectId
            ? historyEnvironments[0]?.organization_name
            : undefined) ??
        (organizations.length === 1 ? organizations[0].name : undefined);
    const projectOrganization = individual
        ? (manageableOrganizations.find(
              ({ name }) => name === activeOrganization,
          )?.name ??
          (manageableOrganizations.length === 1
              ? manageableOrganizations[0].name
              : undefined))
        : activeOrganization;
    const needsFirstProject =
        canManageProjects &&
        Boolean(environments.data) &&
        environments.items.length === 0;
    const projectsAction = needsFirstProject
        ? "Create your first project"
        : "Projects & environments";
    const loadingProjectSetup =
        individual &&
        (installation.loading ||
            (canManageProjects && environments.loading && !environments.data));
    const events = useEventHistory(
        environmentId,
        historyFilters,
        eventPageDepth,
        expire,
    );
    const [settings, setSettings] = useState<{
        id?: string;
        scope?: string;
    } | null>(null);
    const [projectsDialog, setProjectsDialog] = useState<{
        startCreating: boolean;
    } | null>(null);
    const [showOrganizations, setShowOrganizations] = useState(false);
    const [showNotifications, setShowNotifications] = useState(false);
    const [managingMembers, setManagingMembers] = useState(false);
    const [configRevision, setConfigRevision] = useState(0);
    const [loggingOut, setLoggingOut] = useState(false);
    const [logoutError, setLogoutError] = useState("");
    const eventLinks = useRef<(HTMLAnchorElement | null)[]>([]);
    const summaryList = events.data?.events ?? [];
    const selected = eventId ?? summaryList[0]?.id;
    const summary = summaryList.find(({ id }) => id === selected);
    const canSetUpCapture =
        !demo &&
        !hasHistoryFilters &&
        !loadingProjectSetup &&
        !needsFirstProject;
    const captureEndpoints = useResource<{ endpoints: Endpoint[] }>(
        canSetUpCapture && events.data && !selected && !events.error
            ? environmentId
                ? `/api/endpoints?environment_id=${encodeURIComponent(environmentId)}`
                : "/api/endpoints"
            : "",
        { revision: configRevision, onExpired: expire },
    );
    const firstEndpoint = captureEndpoints.data?.endpoints[0];
    const captureHint = loadingProjectSetup
        ? "Checking your project setup…"
        : needsFirstProject
          ? "Create a project and its first environment before adding a capture endpoint."
          : firstEndpoint
            ? "Send a webhook to your capture URL. It will appear here automatically."
            : captureEndpoints.data
              ? "Create a capture endpoint to get the URL for your first webhook."
              : "Captured webhooks will appear here automatically.";
    const captureAction = canSetUpCapture && (
        <button
            type="button"
            className="button button-primary"
            onClick={() =>
                openSettings(
                    firstEndpoint?.id,
                    firstEndpoint ? environmentId : undefined,
                )
            }
        >
            {firstEndpoint
                ? "View webhook URL"
                : captureEndpoints.data
                  ? "Set up an endpoint"
                  : "Open endpoint settings"}
        </button>
    );

    function openSettings(id?: string, scope?: string) {
        if (environments.data) environments.refresh();
        setSettings({ id, scope });
    }

    function resetEventPage() {
        setEventPageDepth(1);
        if (eventId) window.history.replaceState(null, "", "/");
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
                            {canSetUpEmailLogin && (
                                <Link
                                    href="/auth/email"
                                    prefetch={false}
                                    className="button header-button"
                                    aria-label="Set up email login"
                                    title="Set up email login"
                                >
                                    <UserRound size={16} aria-hidden="true" />
                                    <span>Email login</span>
                                </Link>
                            )}
                            {installation.data?.can_create_organization && (
                                <button
                                    type="button"
                                    className="button header-button"
                                    aria-label="Organizations"
                                    title="Organizations"
                                    onClick={() => setShowOrganizations(true)}
                                >
                                    <Building2 size={16} aria-hidden="true" />{" "}
                                    <span>Organizations</span>
                                </button>
                            )}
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
                            {notificationsEnabled && (
                                <button
                                    type="button"
                                    className="icon-button"
                                    aria-label="Phone notifications"
                                    title="Phone notifications"
                                    onClick={() => setShowNotifications(true)}
                                >
                                    <Bell size={18} aria-hidden="true" />
                                </button>
                            )}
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
            {((individual && installation.data) || canManageProjects) && (
                <div className="organization-context">
                    {individual && (
                        <div className="organization-context-label">
                            <span>Organization</span>
                            <strong>
                                {activeOrganization ??
                                    (organizations.length
                                        ? "All organizations"
                                        : "No organization assigned")}
                            </strong>
                        </div>
                    )}
                    {canManageProjects && (
                        <div className="organization-actions">
                            <button
                                className={
                                    needsFirstProject
                                        ? "button button-primary"
                                        : "button"
                                }
                                type="button"
                                aria-label={projectsAction}
                                onClick={() =>
                                    setProjectsDialog({
                                        startCreating: needsFirstProject,
                                    })
                                }
                            >
                                <span className="organization-action-full">
                                    {projectsAction}
                                </span>
                                <span className="organization-action-short">
                                    {needsFirstProject
                                        ? "First project"
                                        : "Projects"}
                                </span>
                            </button>
                            {individual &&
                                manageableOrganizations.length > 0 && (
                                    <button
                                        className="button"
                                        type="button"
                                        onClick={() => {
                                            environments.refresh();
                                            setManagingMembers(true);
                                        }}
                                    >
                                        <Users size={16} aria-hidden="true" />{" "}
                                        Members
                                    </button>
                                )}
                        </div>
                    )}
                </div>
            )}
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
                                    ? `${summaryList.length} ${eventPageDepth === 1 && !hasHistoryFilters ? "recent " : ""}${summaryList.length === 1 ? "request" : "requests"}`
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
                            <EnvironmentFilter
                                environments={historyEnvironments}
                                loading={environments.loading}
                                value={environmentId}
                                onChange={(id) => {
                                    setEnvironmentId(id);
                                    setHistoryFilters({
                                        ...historyFilters,
                                        endpointId: "",
                                    });
                                    resetEventPage();
                                }}
                            />
                            <EventHistoryFilters
                                key={environmentId}
                                environmentId={environmentId}
                                environments={environments.items}
                                organizations={organizations}
                                revision={configRevision}
                                filters={historyFilters}
                                onApply={(filters) => {
                                    if (
                                        filters.organizationId ===
                                            historyFilters.organizationId &&
                                        filters.projectId ===
                                            historyFilters.projectId &&
                                        filters.endpointId ===
                                            historyFilters.endpointId &&
                                        filters.from === historyFilters.from &&
                                        filters.through ===
                                            historyFilters.through
                                    )
                                        return;
                                    if (
                                        environmentId &&
                                        (filters.organizationId ||
                                            filters.projectId) &&
                                        !filterHistoryEnvironments(
                                            environments.items,
                                            filters,
                                        ).some(({ id }) => id === environmentId)
                                    ) {
                                        setEnvironmentId("");
                                    }
                                    setHistoryFilters(filters);
                                    resetEventPage();
                                }}
                                onExpired={expire}
                            />
                            {environments.error && (
                                <ErrorMessage onRetry={environments.refresh}>
                                    {environments.error}
                                </ErrorMessage>
                            )}
                        </div>
                    )}
                    {(!events.data || summaryList.length > 0) && (
                        <div className="rail-divider">
                            <span>Incoming requests</span>
                            <span>UTC</span>
                        </div>
                    )}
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
                                <p>
                                    {hasHistoryFilters
                                        ? "No requests match these filters."
                                        : environmentId
                                          ? "No requests captured in this environment."
                                          : "No requests captured yet."}
                                </p>
                                {!demo && !hasHistoryFilters && (
                                    <div className="rail-empty-setup">
                                        <p>{captureHint}</p>
                                        {captureAction}
                                    </div>
                                )}
                            </div>
                        )
                    ) : (
                        !events.error && (
                            <Skeleton label="Loading events" rows={5} />
                        )
                    )}
                    {events.data?.next_before && (
                        <div className="event-list-pagination">
                            <button
                                type="button"
                                className="button"
                                disabled={
                                    events.loading || Boolean(events.error)
                                }
                                onClick={() =>
                                    setEventPageDepth((depth) => depth + 1)
                                }
                            >
                                {events.loading
                                    ? "Loading events…"
                                    : "Load older events"}
                            </button>
                        </div>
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
                            onPhoneNotifications={
                                notificationsEnabled
                                    ? () => setShowNotifications(true)
                                    : undefined
                            }
                        />
                    ) : events.data ? (
                        <Empty
                            title={
                                hasHistoryFilters
                                    ? "No matching events"
                                    : "No events captured"
                            }
                            action={captureAction}
                        >
                            {hasHistoryFilters
                                ? "Adjust the history filters to see more events."
                                : captureHint}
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
            {showNotifications && notificationsEnabled && (
                <NotificationSettings
                    onClose={() => setShowNotifications(false)}
                    onExpired={expire}
                />
            )}
            {settings && !demo && (
                <Settings
                    endpointId={settings.id}
                    endpointScope={settings.scope}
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
            {projectsDialog && canManageProjects && (
                <ProjectEnvironmentSettings
                    environments={environments}
                    organizationName={projectOrganization}
                    organizations={
                        individual ? manageableOrganizations : undefined
                    }
                    startCreating={projectsDialog.startCreating}
                    onClose={() => setProjectsDialog(null)}
                    onExpired={expire}
                />
            )}
            {showOrganizations &&
                installation.data?.can_create_organization && (
                    <OwnerOrganizations
                        invitationEmailEnabled={invitationEmailEnabled}
                        onClose={() => setShowOrganizations(false)}
                        onExpired={expire}
                    />
                )}
            {managingMembers && manageableOrganizations.length > 0 && (
                <OrganizationMembers
                    invitationEmailEnabled={invitationEmailEnabled}
                    organizations={manageableOrganizations}
                    initialOrganizationId={
                        manageableOrganizations.find(
                            ({ name }) => name === activeOrganization,
                        )?.id ?? manageableOrganizations[0].id
                    }
                    environments={environments.items}
                    onClose={() => setManagingMembers(false)}
                    onExpired={expire}
                />
            )}
        </div>
    );
}
