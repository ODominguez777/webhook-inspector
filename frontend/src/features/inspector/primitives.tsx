import { Activity, AlertTriangle, Archive, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import type { DeliveryState } from "@/lib/contracts";

const labels: Record<DeliveryState, string> = {
    capture_only: "Captured only",
    queued: "Queued",
    sending: "Sending",
    succeeded: "Succeeded",
    failed: "Failed",
    unknown: "Unknown",
};

export function Status({ state }: { state: DeliveryState }) {
    return (
        <span className={`status status-${state}`}>
            <span className="status-dot" />
            {labels[state] ?? state}
        </span>
    );
}

export function Method({ method }: { method: string }) {
    return (
        <span
            className={`method method-${method.toLowerCase().replace(/[^a-z]/g, "")}`}
        >
            {method}
        </span>
    );
}

export function Brand() {
    return (
        <span className="brand">
            <span className="brand-mark">
                <Activity size={19} aria-hidden="true" />
            </span>
            <span>Webhook Inspector</span>
        </span>
    );
}

const compactTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
});
const fullTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
});

export function Time({
    value,
    compact = false,
}: {
    value: string;
    compact?: boolean;
}) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return <span>{value}</span>;
    const full = `${fullTime.format(date)} UTC`;
    return (
        <time dateTime={value} title={full}>
            {compact ? compactTime.format(date) : full}
        </time>
    );
}

export function ErrorMessage({
    children,
    onRetry,
}: {
    children: ReactNode;
    onRetry?: () => void;
}) {
    return (
        <div className="notice notice-error" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{children}</span>
            {onRetry && (
                <button
                    type="button"
                    className="button button-small"
                    onClick={onRetry}
                >
                    Retry
                </button>
            )}
        </div>
    );
}

export function Empty({
    title,
    children,
    action,
    unavailable = false,
}: {
    title: string;
    children: ReactNode;
    action?: ReactNode;
    unavailable?: boolean;
}) {
    const Icon = unavailable ? AlertTriangle : Archive;

    return (
        <div
            className={
                unavailable
                    ? "empty-state empty-state-unavailable"
                    : "empty-state"
            }
        >
            <span className="empty-icon">
                <Icon size={21} aria-hidden="true" />
            </span>
            <h2>{title}</h2>
            <p>{children}</p>
            {action}
        </div>
    );
}

export function Skeleton({
    label,
    rows = 3,
}: {
    label: string;
    rows?: number;
}) {
    return (
        <div className="skeleton" role="status" aria-label={label}>
            <span className="sr-only">{label}</span>
            {Array.from({ length: rows }, (_, index) => (
                <span key={index} aria-hidden="true" />
            ))}
        </div>
    );
}

export function Spinner() {
    return <LoaderCircle className="spinner" size={15} aria-hidden="true" />;
}
