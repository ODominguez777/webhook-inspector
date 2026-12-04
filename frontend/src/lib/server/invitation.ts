import "server-only";
import { cookies } from "next/headers";

export const invitationTokenPattern = /^[0-9a-f]{64}$/;

function invitationCookie() {
    const secure = process.env.ALLOW_INSECURE_HTTP !== "true";
    return { secure, name: secure ? "__Host-wi-invite" : "wi-invite" };
}

export async function pendingInvitation() {
    const token = (await cookies()).get(invitationCookie().name)?.value;
    return token && invitationTokenPattern.test(token) ? token : undefined;
}

export async function setPendingInvitation(token = "") {
    const { name, secure } = invitationCookie();
    (await cookies()).set(name, token, {
        httpOnly: true,
        secure,
        sameSite: "lax",
        path: "/",
        maxAge: token ? 30 * 60 : 0,
    });
}
