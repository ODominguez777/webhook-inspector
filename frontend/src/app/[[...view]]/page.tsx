import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Inspector } from "@/features/inspector/inspector";
import { eventUrl, uuidPattern } from "@/lib/contracts";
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
    const token = (await cookies()).get(sessionName(mode))?.value;
    if (!getSession(token, mode)) {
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
