import { ArrowDownRight, CornerDownRight, Send, Timer } from "lucide-react";
import type { Attempt } from "@/lib/contracts";
import { Status, Time } from "./primitives";

function errorLabel(error: string): string {
    return error
        .replaceAll("_", " ")
        .replace(/^./, (letter) => letter.toUpperCase());
}

export function DeliveryView({ attempts }: { attempts: Attempt[] }) {
    return (
        <div className="delivery">
            <div className="section-tools">
                <div>
                    <h2>Delivery history</h2>
                    <p>
                        {attempts.length}{" "}
                        {attempts.length === 1 ? "attempt" : "attempts"}
                    </p>
                </div>
            </div>
            {attempts.length === 0 ? (
                <div className="content-empty">
                    <Send size={23} aria-hidden="true" />
                    <h3>No delivery attempts</h3>
                    <p>
                        This event was captured without any forwarding activity.
                    </p>
                </div>
            ) : (
                <ol className="timeline">
                    {attempts.map((attempt) => {
                        const initial = attempt.trigger === "forward";
                        return (
                            <li key={attempt.id}>
                                <span className="timeline-marker">
                                    {initial ? (
                                        <ArrowDownRight
                                            size={15}
                                            aria-hidden="true"
                                        />
                                    ) : (
                                        <CornerDownRight
                                            size={15}
                                            aria-hidden="true"
                                        />
                                    )}
                                </span>
                                <div className="attempt">
                                    <div className="attempt-heading">
                                        <h3>
                                            {initial
                                                ? "Initial delivery"
                                                : "Manual replay"}
                                        </h3>
                                        <Status state={attempt.state} />
                                    </div>
                                    <code className="attempt-url">
                                        {attempt.destination_url ||
                                            "Destination snapshot pending"}
                                    </code>
                                    <dl>
                                        <div>
                                            <dt>Queued</dt>
                                            <dd>
                                                <Time
                                                    value={attempt.queued_at}
                                                />
                                            </dd>
                                        </div>
                                        <div>
                                            <dt>Started</dt>
                                            <dd>
                                                {attempt.started_at ? (
                                                    <Time
                                                        value={
                                                            attempt.started_at
                                                        }
                                                    />
                                                ) : (
                                                    "Pending"
                                                )}
                                            </dd>
                                        </div>
                                        <div>
                                            <dt>Finished</dt>
                                            <dd>
                                                {attempt.finished_at ? (
                                                    <Time
                                                        value={
                                                            attempt.finished_at
                                                        }
                                                    />
                                                ) : (
                                                    "Pending"
                                                )}
                                            </dd>
                                        </div>
                                        {attempt.response_status !== null && (
                                            <div>
                                                <dt>Response</dt>
                                                <dd>
                                                    HTTP{" "}
                                                    {attempt.response_status}
                                                </dd>
                                            </div>
                                        )}
                                        {attempt.error_kind && (
                                            <div>
                                                <dt>Error</dt>
                                                <dd>
                                                    {errorLabel(
                                                        attempt.error_kind,
                                                    )}
                                                </dd>
                                            </div>
                                        )}
                                        {attempt.response_status === null &&
                                            !attempt.error_kind &&
                                            (attempt.state === "queued" ||
                                                attempt.state ===
                                                    "sending") && (
                                                <div>
                                                    <dt>Response</dt>
                                                    <dd>
                                                        <Timer
                                                            size={13}
                                                            aria-hidden="true"
                                                        />{" "}
                                                        Awaiting response
                                                    </dd>
                                                </div>
                                            )}
                                    </dl>
                                </div>
                            </li>
                        );
                    })}
                </ol>
            )}
        </div>
    );
}
