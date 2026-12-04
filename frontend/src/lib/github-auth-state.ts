export type InspectorAccess =
    | "allowed"
    | "mfa-required"
    | "forbidden"
    | "expired"
    | "unavailable"
    | "preview";

export type GithubAuthState = {
    status?: "signed-out" | "mfa" | "verified";
    access?: InspectorAccess;
    factorId?: string;
    secret?: string;
    qrCode?: string;
    error?: string;
};

export function canOpenInspector(
    status: GithubAuthState["status"],
    access: GithubAuthState["access"],
    factorId?: string,
) {
    return (
        access === "allowed" &&
        (status === "verified" || (status === "mfa" && !factorId))
    );
}
