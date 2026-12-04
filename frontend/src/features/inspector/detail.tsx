"use client";

import {
    AlertTriangle,
    ArrowLeft,
    CalendarClock,
    ChevronRight,
    CircleHelp,
    List,
    RotateCcw,
    Terminal,
} from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";
import type {
    Attempt,
    AttemptsPage,
    CapturedEvent,
    Destination,
    EventSummary,
    Payload,
    ReplayResponse,
} from "@/lib/contracts";
import { ApiError, errorMessage, request } from "./api";
import { useResource } from "./data";
import { DeliveryView } from "./delivery";
import { Dialog } from "./dialog";
import { HeadersView } from "./headers";
import { PayloadView } from "./payload";
import {
    ErrorMessage,
    Method,
    Skeleton,
    Spinner,
    Status,
    Time,
} from "./primitives";

const panels = [
    { id: "headers", label: "Headers", icon: List },
    { id: "payload", label: "Payload", icon: Terminal },
    { id: "delivery", label: "Delivery", icon: SendIcon },
] as const;

function SendIcon({ size }: { size: number }) {
    return <RotateCcw size={size} aria-hidden="true" />;
}

type Tab = (typeof panels)[number]["id"];

function keyFor(id: string): string {
    return `wi-pending-replay:${id}`;
}

function pendingKey(id: string): string | null {
    if (typeof window === "undefined") return null;
    try {
        return window.sessionStorage.getItem(keyFor(id));
    } catch {
        return null;
    }
}

function rememberKey(id: string, value: string | null) {
    try {
        if (value) window.sessionStorage.setItem(keyFor(id), value);
        else window.sessionStorage.removeItem(keyFor(id));
    } catch {
        // The current tab keeps its key in the component if storage is unavailable.
    }
}

export function Detail({
    id,
    summary,
    demo,
    configRevision,
    onBack,
    onExpired,
    onReplay,
    onSettings,
    onPhoneNotifications,
}: {
    id: string;
    summary?: EventSummary;
    demo: boolean;
    configRevision: number;
    onBack: () => void;
    onExpired: () => void;
    onReplay: () => void;
    onSettings: (id: string) => void;
    onPhoneNotifications?: () => void;
}) {
    const base = `/api/events/${id}`;
    const detail = useResource<CapturedEvent>(base, { onExpired });
    const payload = useResource<Payload>(`${base}/payload`, { onExpired });
    const attempts = useResource<AttemptsPage>(`${base}/attempts`, {
        onExpired,
        interval: 1800,
    });
    const event = detail.data ?? summary;
    const endpointId = event?.endpoint_id;
    const config = useResource<{ destination: Destination | null }>(
        endpointId ? `/api/endpoints/${endpointId}/destination` : "",
        { onExpired, revision: configRevision },
    );
    const [active, setActive] = useState<Tab>("payload");
    const [confirming, setConfirming] = useState(false);
    const [sending, setSending] = useState(false);
    const [replayError, setReplayError] = useState("");
    const [retryKey, setRetryKey] = useState(() => pendingKey(id));
    const [optimistic, setOptimistic] = useState<Attempt[]>([]);
    const [olderAttempts, setOlderAttempts] = useState<AttemptsPage | null>(
        null,
    );
    const [loadingOlder, setLoadingOlder] = useState(false);
    const [olderError, setOlderError] = useState("");
    const [announcement, setAnnouncement] = useState("");
    const tabs = useRef<(HTMLButtonElement | null)[]>([]);
    const savedAttempts = attempts.data?.attempts ?? [];
    const byId = new Map(
        [
            ...(olderAttempts?.attempts ?? []),
            ...optimistic,
            ...savedAttempts,
        ].map((attempt) => [attempt.id, attempt]),
    );
    const timeline = [...byId.values()].sort(
        (left, right) =>
            Date.parse(right.queued_at) - Date.parse(left.queued_at),
    );
    const olderCursor = olderAttempts
        ? olderAttempts.next_before
        : attempts.data?.next_before;
    const latest =
        timeline[0]?.state ?? summary?.delivery_state ?? event?.delivery_state;
    const destination = config.data?.destination;
    const canReplay = Boolean(retryKey || destination?.enabled);
    const needsFreshDestination = !demo && !retryKey;
    const canConfirm =
        canReplay &&
        (!needsFreshDestination || (!config.loading && !config.error));

    async function loadOlder() {
        if (!olderCursor || loadingOlder) return;
        setLoadingOlder(true);
        setOlderError("");
        try {
            const page = await request<AttemptsPage>(
                `${base}/attempts?before=${olderCursor}`,
            );
            setOlderAttempts((current) => ({
                ...page,
                attempts: [
                    ...(current?.attempts ?? savedAttempts),
                    ...page.attempts,
                ],
            }));
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) onExpired();
            setOlderError(errorMessage(error));
        } finally {
            setLoadingOlder(false);
        }
    }

    function switchTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
        const last = panels.length - 1;
        const next =
            event.key === "ArrowRight"
                ? (index + 1) % panels.length
                : event.key === "ArrowLeft"
                  ? (index + last) % panels.length
                  : event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? last
                      : -1;
        if (next < 0) return;
        event.preventDefault();
        setActive(panels[next].id);
        tabs.current[next]?.focus();
    }

    async function replay() {
        if (sending) return;
        setSending(true);
        setReplayError("");
        const key = retryKey || window.crypto.randomUUID();
        setRetryKey(key);
        rememberKey(id, key);
        try {
            const outcome = await request<ReplayResponse>(`${base}/replay`, {
                method: "POST",
                data: { replay_key: key },
            });
            const queued: Attempt = {
                id: outcome.id,
                event_id: id,
                trigger: "replay",
                state: outcome.state,
                destination_url: destination?.url ?? "",
                queued_at: new Date().toISOString(),
                started_at: null,
                finished_at: null,
                response_status: null,
                error_kind: null,
            };
            setOptimistic((previous) => [
                queued,
                ...previous.filter((attempt) => attempt.id !== queued.id),
            ]);
            rememberKey(id, null);
            setRetryKey(null);
            setConfirming(false);
            setActive("delivery");
            setAnnouncement("Replay accepted. Delivery history is updating.");
            attempts.refresh();
            onReplay();
        } catch (error) {
            if (
                error instanceof ApiError &&
                error.status < 500 &&
                error.status !== 401 &&
                error.status !== 429
            ) {
                rememberKey(id, null);
                setRetryKey(null);
            }
            if (error instanceof ApiError && error.status === 401) onExpired();
            setReplayError(errorMessage(error));
        } finally {
            setSending(false);
        }
    }

    // The delivery poll also revalidates event scope for a directly opened event.
    if (attempts.denied || (detail.error && !detail.data))
        return (
            <div className="detail-error">
                <button className="button button-back" onClick={onBack}>
                    <ArrowLeft size={16} aria-hidden="true" /> Back to events
                </button>
                <ErrorMessage
                    onRetry={
                        attempts.denied ? attempts.refresh : detail.refresh
                    }
                >
                    {attempts.denied ? attempts.error : detail.error}
                </ErrorMessage>
            </div>
        );
    if (!event || !latest)
        return (
            <div className="detail-loading">
                <Skeleton label="Loading event details" rows={5} />
            </div>
        );

    return (
        <article className="request-detail" aria-labelledby="request-title">
            <header className="detail-header">
                <div className="detail-topline">
                    <button
                        type="button"
                        className="detail-back"
                        onClick={onBack}
                    >
                        <ArrowLeft size={15} aria-hidden="true" /> Events
                    </button>
                    <ChevronRight
                        className="crumb-divider"
                        size={14}
                        aria-hidden="true"
                    />
                    <span className="event-reference" title={event.id}>
                        Event <code>{event.id.slice(0, 8)}</code>
                    </span>
                </div>
                <div className="detail-record">
                    <div className="detail-title">
                        <Method method={event.method} />
                        <h1 id="request-title">{event.request_path}</h1>
                    </div>
                    <button
                        type="button"
                        className="button button-primary replay-button"
                        disabled={!canReplay && (demo || !endpointId)}
                        onClick={() => {
                            setReplayError("");
                            if (needsFreshDestination) config.refresh();
                            setConfirming(true);
                        }}
                    >
                        <RotateCcw size={16} aria-hidden="true" />{" "}
                        {retryKey ? "Retry replay" : "Replay"}
                    </button>
                    <div className="detail-meta">
                        <Status state={latest} />
                        <span className="detail-time">
                            <CalendarClock size={15} aria-hidden="true" />{" "}
                            <Time value={event.received_at} />
                        </span>
                    </div>
                </div>
                <div className="destination-strip">
                    <SendIcon size={15} />
                    <span className="destination-label">
                        {demo && destination ? "Simulator" : "Destination"}
                    </span>
                    {destination?.enabled ? (
                        <code>{destination.url}</code>
                    ) : (
                        <span>
                            {config.error
                                ? "Could not load destination"
                                : !config.data
                                  ? "Loading…"
                                  : destination
                                    ? "Forwarding disabled"
                                    : "No destination configured"}
                        </span>
                    )}
                    {config.error && (
                        <button
                            className="text-button"
                            type="button"
                            onClick={config.refresh}
                        >
                            Retry
                        </button>
                    )}
                    {!demo && endpointId && (
                        <button
                            type="button"
                            className="text-button destination-edit"
                            onClick={() => onSettings(endpointId)}
                        >
                            Configure
                        </button>
                    )}
                </div>
                {latest === "unknown" && (
                    <div className="notice notice-warning">
                        <AlertTriangle size={16} aria-hidden="true" /> The
                        destination may have processed this request.
                    </div>
                )}
            </header>
            <div
                className="tablist"
                role="tablist"
                aria-label="Event inspection"
            >
                {panels.map(({ id: tab, label, icon: Icon }, index) => {
                    const count =
                        tab === "headers"
                            ? detail.data?.headers.length
                            : tab === "delivery" && attempts.data
                              ? timeline.length
                              : undefined;
                    return (
                        <button
                            key={tab}
                            ref={(node) => {
                                tabs.current[index] = node;
                            }}
                            id={`tab-${tab}`}
                            type="button"
                            role="tab"
                            aria-controls="inspection-panel"
                            aria-selected={active === tab}
                            tabIndex={active === tab ? 0 : -1}
                            onClick={() => setActive(tab)}
                            onKeyDown={(event) => switchTab(event, index)}
                        >
                            <Icon size={16} aria-hidden="true" /> {label}
                            {count !== undefined && (
                                <span aria-hidden="true" className="tab-count">
                                    {count}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>
            <section
                className="tab-panel"
                id="inspection-panel"
                role="tabpanel"
                aria-labelledby={`tab-${active}`}
                tabIndex={0}
            >
                {active === "headers" &&
                    (detail.data ? (
                        <HeadersView headers={detail.data.headers} />
                    ) : (
                        <Skeleton label="Loading request headers" />
                    ))}
                {active === "payload" && (
                    <>
                        {payload.error && (
                            <ErrorMessage onRetry={payload.refresh}>
                                {payload.error}
                            </ErrorMessage>
                        )}
                        {payload.data ? (
                            <PayloadView
                                payload={payload.data}
                                id={id}
                                onExpired={onExpired}
                                onPhoneNotifications={onPhoneNotifications}
                            />
                        ) : (
                            !payload.error && (
                                <Skeleton label="Loading request body" />
                            )
                        )}
                    </>
                )}
                {active === "delivery" && (
                    <>
                        {attempts.error && (
                            <ErrorMessage onRetry={attempts.refresh}>
                                {attempts.error}
                            </ErrorMessage>
                        )}
                        {attempts.data || optimistic.length ? (
                            <DeliveryView attempts={timeline} />
                        ) : (
                            !attempts.error && (
                                <Skeleton label="Loading delivery history" />
                            )
                        )}
                        {olderError && (
                            <ErrorMessage>{olderError}</ErrorMessage>
                        )}
                        {olderCursor && (
                            <button
                                type="button"
                                className="button"
                                disabled={loadingOlder}
                                onClick={loadOlder}
                            >
                                {loadingOlder ? <Spinner /> : null} Show older
                                attempts
                            </button>
                        )}
                    </>
                )}
            </section>
            <span className="sr-only" role="status">
                {announcement}
            </span>
            {confirming && (
                <Dialog
                    title={
                        retryKey
                            ? "Retry replay request"
                            : "Replay this webhook?"
                    }
                    onClose={() => {
                        if (!sending) setConfirming(false);
                    }}
                >
                    <div className="dialog-body replay-confirm">
                        <p>
                            {demo
                                ? "The simulator will create a new delivery attempt in your demo session."
                                : "Replay sends the original request to the endpoint’s current forwarding destination."}
                        </p>
                        {needsFreshDestination && config.loading && (
                            <Skeleton
                                label="Checking forwarding destination"
                                rows={1}
                            />
                        )}
                        {needsFreshDestination &&
                            !config.loading &&
                            config.error && (
                                <ErrorMessage onRetry={config.refresh}>
                                    {config.error}
                                </ErrorMessage>
                            )}
                        {needsFreshDestination &&
                            !config.loading &&
                            !config.error &&
                            !destination?.enabled && (
                                <p>
                                    Enable forwarding for this endpoint before
                                    replaying.
                                </p>
                            )}
                        {!retryKey &&
                            (!needsFreshDestination ||
                                (!config.loading && !config.error)) &&
                            destination?.enabled && (
                                <div className="confirmation-destination">
                                    <span>
                                        {demo
                                            ? "Simulator"
                                            : "Current destination"}
                                    </span>
                                    <code>{destination.url}</code>
                                </div>
                            )}
                        {retryKey && (
                            <p>
                                <CircleHelp size={16} aria-hidden="true" />{" "}
                                Retrying this request uses the same replay key
                                and can return the attempt already queued with
                                its original destination.
                            </p>
                        )}
                        {!demo && (
                            <p className="notice notice-warning">
                                <AlertTriangle size={16} aria-hidden="true" />{" "}
                                {latest === "unknown"
                                    ? "The destination may have processed this request. Replay can repeat downstream effects."
                                    : "Replay can repeat downstream effects."}
                            </p>
                        )}
                        {replayError && (
                            <ErrorMessage>{replayError}</ErrorMessage>
                        )}
                    </div>
                    <div className="dialog-actions">
                        <button
                            type="button"
                            className="button"
                            onClick={() => setConfirming(false)}
                            disabled={sending}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className="button button-primary"
                            onClick={replay}
                            disabled={sending || !canConfirm}
                        >
                            {sending ? (
                                <Spinner />
                            ) : (
                                <RotateCcw size={15} aria-hidden="true" />
                            )}{" "}
                            {sending ? "Queuing…" : "Queue replay"}
                        </button>
                    </div>
                </Dialog>
            )}
        </article>
    );
}
