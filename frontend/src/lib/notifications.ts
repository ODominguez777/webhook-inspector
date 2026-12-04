export const notificationEvents = [
    ["github_pr_opened", "GitHub pull request opened"],
    ["github_pr_merged", "GitHub pull request merged"],
    ["gitlab_mr_opened", "GitLab merge request opened"],
    ["gitlab_mr_merged", "GitLab merge request merged"],
] as const;

export type NotificationEvent = (typeof notificationEvents)[number][0];

export type NotificationPreferences = {
    server: string;
    requires_account: boolean;
    topic: string | null;
    paired: boolean;
    events: NotificationEvent[];
};

export type NotificationAction =
    | { action: "create" | "send_code" | "disconnect" }
    | { action: "confirm"; code: string }
    | { action: "save"; events: NotificationEvent[] };

export const pairingCodePattern = /^[a-f\d]{8}$/i;

export type NotificationRuleScalar = string | number | boolean | null;

export type NotificationRule = {
    id: string;
    endpoint_name: string;
    path: string[];
    expected: NotificationRuleScalar;
    message: string;
    enabled: boolean;
};

export const notificationRuleTextLimit = 200;
const invalidRuleText = /[\p{Cc}\p{Cs}]/u;

export function isNotificationRuleSegment(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value !== "" &&
        value.length <= 200 &&
        [...value].length <= 100 &&
        !invalidRuleText.test(value)
    );
}

export function isNotificationRuleScalar(
    value: unknown,
): value is NotificationRuleScalar {
    if (typeof value === "string")
        return (
            value.length <= notificationRuleTextLimit * 2 &&
            [...value].length <= notificationRuleTextLimit &&
            !invalidRuleText.test(value)
        );
    if (typeof value === "number")
        return (
            Number.isFinite(value) &&
            (!Number.isInteger(value) || Number.isSafeInteger(value))
        );
    return value === null || typeof value === "boolean";
}

function normalizeJsonNumber(source: string): string {
    const [coefficient, exponent = "0"] = source.toLowerCase().split("e");
    const [integer, fraction = ""] = coefficient.split(".");
    const digits = (integer.replace("-", "") + fraction).replace(/^0+/, "");
    if (digits === "") return "0";

    let end = digits.length;
    while (digits[end - 1] === "0") end--;
    const power = Number(exponent) - fraction.length + digits.length - end;
    const sign = integer.startsWith("-") ? "-" : "";
    return `${sign}${digits.slice(0, end)}e${power}`;
}

export function isExactNotificationRuleNumber(
    source: string,
    value: number,
): boolean {
    return (
        Number.isFinite(value) &&
        normalizeJsonNumber(source) ===
            normalizeJsonNumber(JSON.stringify(value))
    );
}

export function isNotificationRuleMessage(value: string): boolean {
    return (
        value !== "" &&
        value.length <= notificationRuleTextLimit * 2 &&
        [...value].length <= notificationRuleTextLimit &&
        !invalidRuleText.test(value.replaceAll("\n", ""))
    );
}
