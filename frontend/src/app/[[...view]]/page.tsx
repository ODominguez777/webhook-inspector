import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Inspector } from "@/features/inspector/inspector";
import { eventUrl, uuidPattern } from "@/lib/contracts";
import {
    inspectorSessionAccess,
    operatorAccessToken,
    supabaseOperatorMode,
} from "@/lib/server/github-auth";
import { appMode, getSession, sessionName } from "@/lib/server/session";

export default async function InspectorPage({
    params,
}: {
    params: Promise<{ view?: string[] }>;
}) {
    const { view } = await params;
    if (
        view &&
        !(
            view.length === 2 &&
            view[0] === "events" &&
            uuidPattern.test(view[1])
        )
    )
        notFound();
    const mode = appMode();
    if (supabaseOperatorMode()) {
        const token = await operatorAccessToken(false);
        if (!token) redirect("/auth/github");
        if ((await inspectorSessionAccess(token)) !== "allowed")
            redirect("/auth/github");
    } else if (
        !getSession((await cookies()).get(sessionName(mode))?.value, mode)
    ) {
        const returnTo = encodeURIComponent(view ? eventUrl(view[1]) : "/");
        redirect(
            mode === "demo"
                ? `/auth/demo?returnTo=${returnTo}`
                : `/login?returnTo=${returnTo}`,
        );
    }
    return (
        <Inspector
            demo={mode === "demo"}
            webhookBase={
                mode === "operator"
                    ? (process.env.PUBLIC_WEBHOOK_BASE_URL ?? "")
                    : ""
            }
        />
    );
}
