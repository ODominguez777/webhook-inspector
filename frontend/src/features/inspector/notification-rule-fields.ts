import {
    isExactNotificationRuleNumber,
    isNotificationRuleScalar,
    isNotificationRuleSegment,
    type NotificationRuleScalar,
} from "@/lib/notifications";

export type RuleField = { path: string[]; value: NotificationRuleScalar };

const recommendedPaths = [
    ["object_attributes", "action"],
    ["type"],
    ["action"],
];
const fieldLimit = 80;
const scanLimit = 2_000;

function isContainer(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object";
}

export function notificationRuleFields(text: string): RuleField[] {
    let root: unknown;
    try {
        root = JSON.parse(
            text,
            (_key, value: unknown, context?: { source?: string }) => {
                if (
                    typeof value === "number" &&
                    (context?.source === undefined ||
                        !isExactNotificationRuleNumber(context.source, value))
                )
                    return undefined;
                return value;
            },
        );
    } catch {
        return [];
    }
    if (!isContainer(root)) return [];

    const fields = new Map<string, RuleField>();
    function add(path: string[], value: unknown) {
        if (isNotificationRuleScalar(value))
            fields.set(JSON.stringify(path), { path, value });
    }
    for (const path of recommendedPaths) {
        let value: unknown = root;
        for (const key of path)
            value =
                isContainer(value) && Object.hasOwn(value, key)
                    ? value[key]
                    : undefined;
        add(path, value);
    }

    let scanned = 0;
    function scan(container: Record<string, unknown>, parent: string[]) {
        for (const key in container) {
            if (++scanned > scanLimit || fields.size === fieldLimit) break;
            if (
                !Object.hasOwn(container, key) ||
                !isNotificationRuleSegment(key)
            )
                continue;
            const path = [...parent, key];
            const value = container[key];
            if (isContainer(value)) {
                if (path.length < 8) scan(value, path);
            } else add(path, value);
        }
    }
    scan(root, []);
    return [...fields.values()];
}

export function formatRulePath(path: string[]): string {
    return path.reduce((label, segment) => {
        if (/^(0|[1-9]\d*)$/.test(segment)) return `${label}[${segment}]`;
        if (/^[A-Za-z_$][\w$]*$/.test(segment))
            return label ? `${label}.${segment}` : segment;
        return `${label}[${JSON.stringify(segment)}]`;
    }, "");
}
