import { expect, test, vi } from "vitest";
import { canOpenInspector } from "@/lib/github-auth-state";
import {
    githubAuthStatus,
    githubPasswordAccount,
    inspectorAccessFromResponse,
    inspectorRegistrationEpoch,
    readGithubAuthState,
    registerInspectorSession,
    verifiedGithubPrimaryEmail,
} from "./github-auth";

test("reads the registration epoch with the private service credential and binds it to the new session", async () => {
    vi.stubEnv("BACKEND_URL", "http://localhost:3001");
    vi.stubEnv("OPERATOR_API_TOKEN", "test-service-token");
    const fetch = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ epoch: 0 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    try {
        const epoch = await inspectorRegistrationEpoch();
        expect(epoch).toBe(0);
        expect(await registerInspectorSession("fresh-token", epoch!)).toBe(
            true,
        );
        expect(fetch).toHaveBeenNthCalledWith(
            1,
            new URL("http://localhost:3001/api/session/registration-epoch"),
            expect.objectContaining({
                method: "GET",
                headers: { Authorization: "Bearer test-service-token" },
            }),
        );
        expect(fetch).toHaveBeenNthCalledWith(
            2,
            new URL("http://localhost:3001/api/session/register"),
            expect.objectContaining({
                method: "POST",
                body: '{"epoch":0}',
                headers: expect.objectContaining({
                    "X-Inspector-Session": "fresh-token",
                }),
            }),
        );
    } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    }
});

test("only treats a GitHub session as verified when it used TOTP at AAL2", () => {
    expect(githubAuthStatus(["github"], "aal1")).toBe("mfa");
    expect(githubAuthStatus(["github"], "aal2")).toBe("mfa");
    expect(githubAuthStatus(["github"], "aal2", [{ method: "otp" }])).toBe(
        "mfa",
    );
    expect(githubAuthStatus(["github"], "aal1", [{ method: "totp" }])).toBe(
        "mfa",
    );
    expect(githubAuthStatus(["github"], "aal2", [{ method: "totp" }])).toBe(
        "verified",
    );
    expect(githubAuthStatus(["email"], "aal2")).toBe("signed-out");
    expect(githubAuthStatus(["github"], undefined)).toBe("signed-out");
});

test("recognizes an opted-in password session for a GitHub-linked identity", () => {
    const password = [{ method: "password" }];
    expect(githubAuthStatus(["github"], "aal1", password)).toBe("signed-out");
    expect(githubAuthStatus(["github"], "aal1", password, true)).toBe("mfa");
    expect(githubAuthStatus(["email"], "aal1", password, true)).toBe(
        "signed-out",
    );
    expect(githubAuthStatus(["github"], "aal2", password, true)).toBe("mfa");
    expect(
        githubAuthStatus(
            ["github"],
            "aal2",
            [...password, { method: "totp" }],
            true,
        ),
    ).toBe("verified");
});

test("requires a provider-verified GitHub address matching the confirmed primary email", () => {
    const account = {
        app_metadata: { providers: ["github"] },
        email: "primary@example.test",
        email_confirmed_at: "2026-12-01T00:00:00Z",
        identities: [
            {
                provider: "github",
                id: "github-identity",
                identity_id: "github-identity-id",
                user_id: "existing-user-id",
                identity_data: {
                    email: "PRIMARY@example.test",
                    email_verified: true,
                },
            },
        ],
    } satisfies Parameters<typeof verifiedGithubPrimaryEmail>[0];
    expect(verifiedGithubPrimaryEmail(account)).toBe(account.email);
    expect(
        verifiedGithubPrimaryEmail({
            ...account,
            email_confirmed_at: undefined,
        }),
    ).toBeUndefined();
    expect(
        verifiedGithubPrimaryEmail({
            ...account,
            email: "different@example.test",
        }),
    ).toBeUndefined();
    expect(
        verifiedGithubPrimaryEmail({
            ...account,
            app_metadata: { providers: ["email"] },
        }),
    ).toBeUndefined();
    expect(
        verifiedGithubPrimaryEmail({ ...account, identities: [] }),
    ).toBeUndefined();
});

test("requires both authorized access and any enrolled factor before opening", () => {
    expect(canOpenInspector("mfa", "allowed")).toBe(true);
    expect(canOpenInspector("mfa", "allowed", "enrolled-factor")).toBe(false);
    expect(canOpenInspector("verified", "allowed")).toBe(true);
    expect(canOpenInspector("verified", "forbidden")).toBe(false);
    expect(canOpenInspector("mfa", "mfa-required")).toBe(false);
    expect(canOpenInspector("mfa", "unavailable")).toBe(false);
    expect(
        inspectorAccessFromResponse(new Response(null, { status: 401 })),
    ).toBe("expired");
});

test("password setup requires an authorized OAuth session for the same GitHub user", async () => {
    vi.stubEnv("APP_MODE", "operator");
    vi.stubEnv("OPERATOR_AUTH", "supabase");
    vi.stubEnv("SUPABASE_EMAIL_PASSWORD_ENABLED", "true");
    vi.stubEnv("BACKEND_URL", "http://localhost:3001");
    vi.stubEnv("OPERATOR_API_TOKEN", "test-service-token");
    const access = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", access);
    const user = {
        id: "existing-user-id",
        app_metadata: { providers: ["github"] },
        email: "primary@example.test",
        email_confirmed_at: "2026-12-01T00:00:00Z",
        identities: [
            {
                provider: "github",
                identity_data: {
                    email: "primary@example.test",
                    email_verified: true,
                },
            },
        ],
    };
    const claims = {
        sub: user.id,
        app_metadata: user.app_metadata,
        aal: "aal2",
        amr: [{ method: "oauth" }, { method: "totp" }],
    };
    const client = {
        auth: {
            getClaims: async () => ({ data: { claims } }),
            getUser: async () => ({ data: { user } }),
            getSession: async () => ({
                data: { session: { access_token: "test-access-token" } },
            }),
            mfa: {
                listFactors: async () => ({
                    data: { totp: [{ id: "enrolled-factor" }] },
                }),
            },
        },
    } as unknown as Parameters<typeof githubPasswordAccount>[0];
    try {
        expect(await githubPasswordAccount(client)).toEqual({
            email: user.email,
            userId: user.id,
        });
        claims.sub = "different-user-id";
        expect(await githubPasswordAccount(client)).toBeNull();
        claims.sub = user.id;
        claims.aal = "aal1";
        claims.amr = [{ method: "oauth" }];
        expect(await githubPasswordAccount(client)).toBeNull();
        claims.aal = "aal2";
        claims.amr = [{ method: "password" }, { method: "totp" }];
        expect(await githubPasswordAccount(client)).toBeNull();
        claims.amr = [{ method: "oauth" }, { method: "totp" }];
        access.mockResolvedValueOnce(new Response(null, { status: 403 }));
        expect(await githubPasswordAccount(client)).toBeNull();
        vi.stubEnv("SUPABASE_EMAIL_PASSWORD_ENABLED", "false");
        expect(await githubPasswordAccount(client)).toBeNull();
    } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    }
});

test("distinguishes MFA from an absent membership", () => {
    expect(
        inspectorAccessFromResponse(new Response(null, { status: 204 })),
    ).toBe("allowed");
    expect(
        inspectorAccessFromResponse(
            new Response(null, {
                status: 403,
                headers: { "x-inspector-access": "mfa-required" },
            }),
        ),
    ).toBe("mfa-required");
    expect(
        inspectorAccessFromResponse(new Response(null, { status: 403 })),
    ).toBe("forbidden");
    expect(
        inspectorAccessFromResponse(new Response(null, { status: 503 })),
    ).toBe("unavailable");
});

test("offers first-time authenticator setup when a member still needs admin MFA", async () => {
    vi.stubEnv("APP_MODE", "operator");
    vi.stubEnv("OPERATOR_AUTH", "supabase");
    vi.stubEnv("BACKEND_URL", "http://localhost:3001");
    vi.stubEnv("OPERATOR_API_TOKEN", "test-service-token");
    vi.stubGlobal(
        "fetch",
        vi.fn(
            async () =>
                new Response(null, {
                    status: 403,
                    headers: { "x-inspector-access": "mfa-required" },
                }),
        ),
    );
    const client = {
        auth: {
            getClaims: async () => ({
                data: {
                    claims: {
                        app_metadata: { providers: ["github"] },
                        aal: "aal1",
                    },
                },
            }),
            getSession: async () => ({
                data: { session: { access_token: "test-access-token" } },
            }),
            mfa: { listFactors: async () => ({ data: { totp: [] } }) },
        },
    } as unknown as Parameters<typeof readGithubAuthState>[0];
    try {
        const state = await readGithubAuthState(client);
        expect(state).toEqual({
            status: "mfa",
            access: "mfa-required",
            factorId: undefined,
        });
        expect(
            canOpenInspector(state.status, state.access, state.factorId),
        ).toBe(false);
    } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    }
});
