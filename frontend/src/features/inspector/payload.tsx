"use client";

import { BellPlus, Braces, Download, FileText } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import type { Payload } from "@/lib/contracts";
import { formatJson } from "./json";
import { notificationRuleFields } from "./notification-rule-fields";
import { NotificationRuleForm } from "./notification-rule-form";
import { ErrorMessage, Spinner } from "./primitives";

const previewLimit = 65_536;
const previewLines = 1000;
const highlighting =
    /("(?:[^"\\]|\\.)*"(?=\s*:))|("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)|\b(true|false|null)\b/gi;
const numberFormat = new Intl.NumberFormat("en-US");

function highlightedLine(line: string) {
    const parts = [];
    let offset = 0;
    for (const token of line.matchAll(highlighting)) {
        parts.push(line.slice(offset, token.index));
        const color = token[1]
            ? "key"
            : token[2]
              ? "string"
              : token[3]
                ? "number"
                : "literal";
        parts.push(
            <span key={token.index} className={`syntax-${color}`}>
                {token[0]}
            </span>,
        );
        offset = token.index + token[0].length;
    }
    parts.push(line.slice(offset));
    return parts;
}

export function PayloadView({
    id,
    payload,
    onExpired,
    onPhoneNotifications,
}: {
    id: string;
    payload: Payload;
    onExpired: () => void;
    onPhoneNotifications?: () => void;
}) {
    const [raw, setRaw] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const [downloadError, setDownloadError] = useState("");
    const [showRule, setShowRule] = useState(false);
    const [ruleSaved, setRuleSaved] = useState(false);
    const ruleFormId = useId();
    const ruleButton = useRef<HTMLButtonElement>(null);
    const canCreateRule = Boolean(onPhoneNotifications);
    const formatted = useMemo(
        () => (payload.text !== null ? formatJson(payload.text) : null),
        [payload.text],
    );
    const ruleFields = useMemo(
        () =>
            canCreateRule && payload.kind === "text" && payload.text !== null
                ? notificationRuleFields(payload.text)
                : [],
        [canCreateRule, payload.kind, payload.text],
    );
    const text = (raw ? payload.text : (formatted ?? payload.text)) ?? "";
    const lines = text.slice(0, previewLimit).split("\n", previewLines + 1);
    const truncated = text.length > previewLimit || lines.length > previewLines;
    const isJson = formatted !== null;
    async function download() {
        setDownloading(true);
        setDownloadError("");
        try {
            const response = await fetch(`/api/events/${id}/body`, {
                cache: "no-store",
            });
            if (response.status === 401) return onExpired();
            if (!response.ok) throw new Error("Download failed");
            const url = URL.createObjectURL(await response.blob());
            const link = document.createElement("a");
            link.href = url;
            link.download = `event-${id}.bin`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {
            setDownloadError(
                "The request body could not be downloaded. Try again.",
            );
        } finally {
            setDownloading(false);
        }
    }
    return (
        <div className="payload">
            <div className="section-tools">
                <div>
                    <h2>Request body</h2>
                    <p>
                        {numberFormat.format(payload.size_bytes)}{" "}
                        {payload.size_bytes === 1 ? "byte" : "bytes"}
                        <span className="meta-separator" />
                        {isJson
                            ? "JSON"
                            : payload.kind === "text"
                              ? "Plain text"
                              : payload.kind === "binary"
                                ? "Binary"
                                : "Empty"}
                    </p>
                </div>
                <div className="payload-actions">
                    {ruleFields.length > 0 && (
                        <button
                            className="button"
                            type="button"
                            ref={ruleButton}
                            aria-expanded={showRule}
                            aria-controls={showRule ? ruleFormId : undefined}
                            onClick={() => {
                                setRuleSaved(false);
                                setShowRule(!showRule);
                            }}
                        >
                            <BellPlus size={15} aria-hidden="true" /> Create
                            rule from this event
                        </button>
                    )}
                    <button
                        className="button"
                        type="button"
                        onClick={download}
                        disabled={downloading}
                    >
                        {downloading ? (
                            <Spinner />
                        ) : (
                            <Download size={15} aria-hidden="true" />
                        )}{" "}
                        Download original
                    </button>
                </div>
            </div>
            {onPhoneNotifications && showRule && ruleFields.length > 0 && (
                <NotificationRuleForm
                    id={ruleFormId}
                    eventId={id}
                    fields={ruleFields}
                    onCancel={() => {
                        setShowRule(false);
                        ruleButton.current?.focus();
                    }}
                    onSaved={() => {
                        setShowRule(false);
                        setRuleSaved(true);
                        ruleButton.current?.focus();
                    }}
                    onExpired={onExpired}
                    onPhoneNotifications={onPhoneNotifications}
                />
            )}
            {onPhoneNotifications && (
                <p
                    className={
                        ruleSaved
                            ? "inline-success payload-rule-success"
                            : "sr-only"
                    }
                    role="status"
                >
                    {ruleSaved && "Notification rule saved."}
                </p>
            )}
            {downloadError && <ErrorMessage>{downloadError}</ErrorMessage>}
            {payload.kind === "text" ? (
                <div className="code-viewer">
                    <div className="code-toolbar">
                        <span className="code-type">
                            {isJson ? (
                                <Braces size={16} aria-hidden="true" />
                            ) : (
                                <FileText size={16} aria-hidden="true" />
                            )}
                            {isJson ? "application/json" : "Text preview"}
                        </span>
                        {isJson && (
                            <div
                                className="code-switch"
                                aria-label="Payload display"
                                role="group"
                            >
                                <button
                                    aria-pressed={!raw}
                                    onClick={() => setRaw(false)}
                                >
                                    Formatted
                                </button>
                                <button
                                    aria-pressed={raw}
                                    onClick={() => setRaw(true)}
                                >
                                    Raw
                                </button>
                            </div>
                        )}
                    </div>
                    <div
                        className="code-scroll"
                        tabIndex={0}
                        role="region"
                        aria-label={
                            raw || !isJson
                                ? "Raw request body"
                                : "Formatted JSON request body"
                        }
                    >
                        <pre>
                            <code>
                                {lines
                                    .slice(0, previewLines)
                                    .map((line, index) => (
                                        <span className="code-line" key={index}>
                                            <span
                                                className="line-number"
                                                aria-hidden="true"
                                            >
                                                {index + 1}
                                            </span>
                                            <span>
                                                {isJson && !raw
                                                    ? highlightedLine(line)
                                                    : line}
                                            </span>
                                            {index <
                                            Math.min(
                                                lines.length,
                                                previewLines,
                                            ) -
                                                1
                                                ? "\n"
                                                : ""}
                                        </span>
                                    ))}
                            </code>
                        </pre>
                    </div>
                    {truncated && (
                        <p className="preview-note">
                            Preview shortened. Download the original for the
                            full request body.
                        </p>
                    )}
                </div>
            ) : (
                <div className="content-empty">
                    <FileText size={22} aria-hidden="true" />
                    <h3>
                        {payload.kind === "empty"
                            ? "Empty request body"
                            : "Binary request body"}
                    </h3>
                    <p>
                        {payload.kind === "empty"
                            ? "The sender did not submit a body."
                            : "Download the original to inspect the captured bytes."}
                    </p>
                </div>
            )}
        </div>
    );
}
