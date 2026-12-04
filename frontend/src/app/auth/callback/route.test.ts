import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    epoch: vi.fn(),
    exchange: vi.fn(),
    register: vi.fn(),
    signOut: vi.fn(),
}));

vi.mock("@/lib/server/github-auth", () => ({
    githubAuthClient: async () => ({
        auth: { exchangeCodeForSession: mocks.exchange },
    }),
    inspectorRegistrationEpoch: mocks.epoch,
    registerInspectorSession: mocks.register,
    signOutGithub: mocks.signOut,
}));

vi.mock("@/lib/server/invitation", () => ({
    pendingInvitation: async () => "pending",
}));

import { GET } from "./route";

const redirect = () =>
    GET(new Request("http://localhost:3000/auth/callback?code=synthetic"));

beforeEach(() => {
    vi.resetAllMocks();
    mocks.epoch.mockResolvedValue(0);
    mocks.exchange.mockResolvedValue({
        data: { session: { access_token: "new-access-token" } },
    });
});

test("takes the registration epoch before exchanging the code, and resumes a pending invitation", async () => {
    mocks.register.mockResolvedValue(true);
    const response = await redirect();
    expect(response.headers.get("location")).toBe("/invite");
    expect(mocks.epoch).toHaveBeenCalledBefore(mocks.exchange);
    expect(mocks.register).toHaveBeenCalledExactlyOnceWith(
        "new-access-token",
        0,
    );
    expect(mocks.signOut).not.toHaveBeenCalled();
});

test("discards the newly exchanged session when registration is denied", async () => {
    mocks.register.mockResolvedValue(false);
    const response = await redirect();
    expect(response.headers.get("location")).toBe("/invite?failed=1");
    expect(mocks.signOut).toHaveBeenCalledOnce();
});
