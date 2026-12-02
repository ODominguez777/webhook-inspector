import { LockKeyhole } from "lucide-react";
import type { CapturedHeader } from "@/lib/contracts";

export function HeadersView({ headers }: { headers: CapturedHeader[] }) {
    return (
        <div>
            <div className="section-tools">
                <div>
                    <h2>Request headers</h2>
                    <p>
                        {headers.length}{" "}
                        {headers.length === 1 ? "value" : "values"}
                    </p>
                </div>
            </div>
            {headers.length ? (
                <div className="table-frame">
                    <table className="headers-table">
                        <thead>
                            <tr>
                                <th scope="col">Name</th>
                                <th scope="col">Value</th>
                            </tr>
                        </thead>
                        <tbody>
                            {headers.map((header, index) => (
                                <tr key={`${header.name}-${index}`}>
                                    <th scope="row">
                                        <code>{header.name}</code>
                                    </th>
                                    <td>
                                        {header.redacted ? (
                                            <span className="masked">
                                                <LockKeyhole
                                                    size={13}
                                                    aria-hidden="true"
                                                />{" "}
                                                Redacted
                                            </span>
                                        ) : (
                                            <code>{header.value}</code>
                                        )}
                                        {!header.redacted &&
                                            header.encoding === "base64" && (
                                                <span className="encoding">
                                                    Base64
                                                </span>
                                            )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : (
                <p className="content-empty">
                    No request headers were captured.
                </p>
            )}
        </div>
    );
}
