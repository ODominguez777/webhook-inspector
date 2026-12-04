import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    access: vi.fn(),
    account: vi.fn(),
    createClient: vi.fn(),
    currentClient: vi.fn(),
    cookieSet: vi.fn(),
    email: vi.fn(),
    enabled: vi.fn(),
    epoch: vi.fn(),
    headers: vi.fn(),
    redirect: vi.fn(),
    register: vi.fn(),
    signOut: vi.fn(),
}));

vi.mock("next/headers", () => ({
    cookies: async () => ({ getAll: () => [], set: mocks.cookieSet }),
    headers: mocks.headers,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/server/github-auth", () => ({
    createGithubAuthClient: mocks.createClient,
    githubAuthClient: mocks.currentClient,
    githubEmailPasswordEnabled: mocks.enabled,
    githubPasswordAccount: mocks.account,
    inspectorRegistrationEpoch: mocks.epoch,
    inspectorSessionAccess: mocks.access,
    registerInspectorSession: mocks.register,
    signOutGithub: mocks.signOut,
    verifiedGithubPrimaryEmail: mocks.email,
}));

import { setEmailPassword, signInWithEmail } from "./actions";

const email = "primary@example.test";
const password = "new-local-password";

function form() {
    const data = new FormData();
    data.set("email", email);
    data.set("password", password);
    data.set("confirmation", password);
    return data;
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("APP_ORIGIN", "https://inspector.example.test");
    vi.stubEnv("TRUST_PROXY_CLIENT_IP", "false");
    mocks.enabled.mockReturnValue(true);
    mocks.epoch.mockResolvedValue(3);
    mocks.register.mockResolvedValue(true);
    mocks.headers.mockResolvedValue(
        new Headers({
            host: "inspector.example.test",
            origin: "https://inspector.example.test",
            "sec-fetch-site": "same-origin",
        }),
    );
});
afterEach(() => vi.unstubAllEnvs());

test("rejects cross-origin password changes", async () => {
    const updateUser = vi.fn();
    mocks.currentClient.mockResolvedValue({ auth: { updateUser } });
    mocks.headers.mockResolvedValue(
        new Headers({
            host: "inspector.example.test",
            origin: "https://other.example.test",
            "sec-fetch-site": "cross-site",
        }),
    );
    expect(await setEmailPassword({}, form())).toHaveProperty("error");
    expect(mocks.currentClient).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
});

test("keeps existing browser sessions when trying a password sign-in", async () => {
    const signInWithPassword = vi.fn();
    mocks.createClient.mockReturnValue({
        auth: {
            getSession: async () => ({
                data: { session: { access_token: "existing-token" } },
            }),
            signInWithPassword,
        },
    });
    expect(await signInWithEmail({}, form())).toHaveProperty("error");
    expect(signInWithPassword).not.toHaveBeenCalled();

    mocks.enabled.mockReturnValue(false);
    mocks.createClient.mockClear();
    expect(await signInWithEmail({}, form())).toHaveProperty("error");
    expect(mocks.createClient).not.toHaveBeenCalled();
});

test("sets a password on the authorized account without changing its email or UID", async () => {
    const id = "existing-user-id";
    const updateUser = vi.fn(async () => ({ data: { user: { id } } }));
    mocks.account.mockResolvedValue({ userId: id, email });
    mocks.currentClient.mockResolvedValue({ auth: { updateUser } });
    expect(await setEmailPassword({}, form())).toHaveProperty("success");
    expect(updateUser).toHaveBeenCalledWith({ password });
});

test("persists password-session cookies only after Axum allows access or requires MFA", async () => {
    mocks.createClient.mockImplementation(({ setAll }) => ({
        auth: {
            getSession: async () => ({ data: { session: null } }),
            signInWithPassword: async () => {
                setAll([
                    { name: "test-cookie", value: "test-value", options: {} },
                ]);
                return {
                    data: {
                        user: { id: "existing-user-id" },
                        session: { access_token: "test-token" },
                    },
                };
            },
        },
    }));
    mocks.email.mockReturnValue(email);
    mocks.access
        .mockResolvedValueOnce("forbidden")
        .mockResolvedValueOnce("mfa-required");
    expect(await signInWithEmail({}, form())).toHaveProperty("error");
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.signOut).toHaveBeenCalledOnce();
    await signInWithEmail({}, form());
    expect(mocks.register).toHaveBeenCalledWith("test-token", 3);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
        "test-cookie",
        "test-value",
        {},
    );
    expect(mocks.redirect).toHaveBeenCalledWith("/auth/github");
});
