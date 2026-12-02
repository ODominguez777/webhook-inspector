import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Login } from "@/features/inspector/login";
import { safeReturn } from "@/lib/server/http";
import { appMode, getSession, sessionName } from "@/lib/server/session";

export default async function LoginPage({
    searchParams,
}: {
    searchParams: Promise<{ returnTo?: string }>;
}) {
    const returnTo = safeReturn((await searchParams).returnTo);
    if (appMode() === "demo") redirect(returnTo);
    if (
        getSession(
            (await cookies()).get(sessionName("operator"))?.value,
            "operator",
        )
    )
        redirect(returnTo);
    return <Login returnTo={returnTo} />;
}
