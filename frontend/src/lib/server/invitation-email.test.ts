import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emailCreatedInvitation } from "./invitation-email";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("resend", () => ({
    Resend: class {
        emails = { send };
    },
}));

const origin = "https://inspector.example.test";
const email = "recipient@example.test";
const token = "a".repeat(64);

function created() {
    return Response.json(
        { invitation_token: token, organization_id: "fixture" },
        { status: 201 },
    );
}

beforeEach(() => {
    send.mockReset();
    vi.stubEnv("APP_ORIGIN", origin);
    vi.stubEnv("RESEND_API_KEY", "test-only");
    vi.stubEnv(
        "RESEND_INVITATION_FROM",
        "Webhook Inspector <onboarding@resend.dev>",
    );
    vi.stubEnv("RESEND_INVITATION_TEMPLATE_ID", "template-fixture");
});

afterEach(() => vi.unstubAllEnvs());

describe("optional delivery of a committed invitation", () => {
    it("does not contact Resend when the backend rejects creation", async () => {
        const rejected = new Response(null, { status: 403 });
        expect(await emailCreatedInvitation(rejected, email)).toBe(rejected);
        expect(send).not.toHaveBeenCalled();
    });

    it("sends the original link from the configured origin with a stable key", async () => {
        send.mockResolvedValue({
            data: { id: "message-fixture" },
            error: null,
        });
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const response = await emailCreatedInvitation(created(), email);
            expect(response.status).toBe(201);
            expect(response.headers.get("cache-control")).toBe("no-store");
            expect(await response.json()).toEqual({
                invitation_token: token,
                organization_id: "fixture",
                email_status: "submitted",
            });
        }
        for (const [message, options] of send.mock.calls) {
            expect(message.to).toBe(email);
            expect(message.template).toEqual({
                id: "template-fixture",
                variables: {
                    INVITATION_URL: `${origin}/invite#token=${token}`,
                },
            });
            expect(options.idempotencyKey).toMatch(
                /^inspector-invitation\/[0-9a-f]{64}$/,
            );
            expect(options.idempotencyKey).not.toContain(token);
        }
        expect(send.mock.calls[0][1].idempotencyKey).toBe(
            send.mock.calls[1][1].idempotencyKey,
        );
    });

    it("preserves the copyable invitation when Resend returns an error", async () => {
        send.mockResolvedValue({
            data: null,
            error: { name: "validation_error" },
        });
        const response = await emailCreatedInvitation(created(), email);
        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({
            invitation_token: token,
            organization_id: "fixture",
            email_status: "failed",
        });
    });
});
