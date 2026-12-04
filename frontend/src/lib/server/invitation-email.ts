import "server-only";
import { createHash } from "node:crypto";
import { Resend } from "resend";
import { field, json } from "./http";
import { invitationTokenPattern } from "./invitation";

export function invitationEmailSettings() {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.RESEND_INVITATION_FROM?.trim();
    const template = process.env.RESEND_INVITATION_TEMPLATE_ID?.trim();
    const origin = process.env.APP_ORIGIN;
    if (!apiKey || !from || !template || !origin) return;
    const url = URL.parse(origin);
    if (!url || url.origin !== origin || url.protocol !== "https:") return;
    return { apiKey, from, template, origin };
}

export async function emailCreatedInvitation(
    response: Response,
    recipient: string,
): Promise<Response> {
    if (response.status !== 201) return response;
    const invitation: unknown = await response
        .clone()
        .json()
        .catch(() => null);
    const token = field(invitation, "invitation_token");
    if (typeof token !== "string" || !invitationTokenPattern.test(token))
        return response;

    const settings = invitationEmailSettings();
    let emailStatus = "failed";
    if (settings) {
        const url = new URL("/invite", settings.origin);
        url.hash = new URLSearchParams({ token }).toString();
        const digest = createHash("sha256").update(token).digest("hex");
        try {
            const resend = new Resend(settings.apiKey);
            const { data, error } = await resend.emails.send(
                {
                    from: settings.from,
                    to: recipient,
                    template: {
                        id: settings.template,
                        variables: { INVITATION_URL: url.href },
                    },
                },
                {
                    idempotencyKey: `inspector-invitation/${digest}`,
                    signal: AbortSignal.timeout(5000),
                },
            );
            if (!error && data?.id) {
                emailStatus = "submitted";
                console.info("Invitation submitted to Resend", {
                    emailId: data.id,
                });
            }
        } catch {
            // The invitation already exists. The administrator can still copy it.
        }
    }
    return json({ ...(invitation as object), email_status: emailStatus }, 201);
}
