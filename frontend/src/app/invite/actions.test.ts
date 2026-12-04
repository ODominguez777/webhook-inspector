import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    redirect: vi.fn(),
    signInWithOAuth: vi.fn(),
    signOut: vi.fn(),
    setInvitation: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/server/github-auth", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/server/github-auth")>()),
    githubAuthClient: async () => ({
        auth: { signInWithOAuth: mocks.signInWithOAuth },
    }),
    supabaseOperatorMode: () => true,
    signOutGithub: mocks.signOut,
}));
vi.mock("@/lib/server/invitation", () => ({
    invitationTokenPattern: /^[0-9a-f]{64}$/,
    pendingInvitation: async () => undefined,
    setPendingInvitation: mocks.setInvitation,
}));

import { continueInvitation } from "./actions";

beforeEach(() => {
    vi.resetAllMocks();
    mocks.signInWithOAuth.mockResolvedValue({
        data: { url: "https://supabase.example/authorize" },
    });
    mocks.signOut.mockResolvedValue({});
    mocks.redirect.mockImplementation((url) => {
        throw new Error(`Redirect: ${url}`);
    });
});

test.each(["login", "switch"])(
    "continues the invitation via GitHub's account picker for %s",
    async (action) => {
        const token = "a".repeat(64);
        const form = new FormData();
        form.set("invitation", token);
        form.set("action", action);
        vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
        try {
            await expect(continueInvitation({}, form)).rejects.toThrow(
                "Redirect: https://supabase.example/authorize",
            );
            expect(mocks.setInvitation).toHaveBeenCalledExactlyOnceWith(token);
            expect(mocks.signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
                provider: "github",
                options: {
                    redirectTo: "http://localhost:3000/auth/callback",
                    queryParams: { prompt: "select_account" },
                },
            });
            expect(mocks.signOut).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllEnvs();
        }
    },
);
