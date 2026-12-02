import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/auth/login/route";
import {
    createSession,
    getSession,
    isSameOrigin,
    revokeSession,
} from "./session";

afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

describe("browser sessions", () => {
    it("throttles one trusted client without locking out other clients", async () => {
        vi.stubEnv("APP_ORIGIN", "https://inspector.example");
        vi.stubEnv("SESSION_SECRET", "synthetic-test-value-01234567890123");
        vi.stubEnv("OPERATOR_PASSWORD", "synthetic-example-password");
        vi.stubEnv("TRUST_PROXY_CLIENT_IP", "true");
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
        const submit = (ip: string, password: string) =>
            login(
                new Request("https://inspector.example/auth/login", {
                    method: "POST",
                    headers: {
                        origin: "https://inspector.example",
                        "content-type": "application/json",
                        "x-real-ip": ip,
                    },
                    body: JSON.stringify({ password }),
                }),
            );

        for (let attempt = 0; attempt < 10; attempt++) {
            expect((await submit("192.0.2.10", "incorrect")).status).toBe(401);
        }
        expect((await submit("192.0.2.10", "incorrect")).status).toBe(429);
        expect(
            (await submit("192.0.2.11", "synthetic-example-password")).status,
        ).toBe(200);
        expect(
            (await submit("192.0.2.10, 192.0.2.11", "incorrect")).status,
        ).toBe(503);
        vi.advanceTimersByTime(60_000);
        expect(
            (await submit("192.0.2.10", "synthetic-example-password")).status,
        ).toBe(200);
    });

    it("rejects altered, expired, and revoked cookies", () => {
        vi.stubEnv("SESSION_SECRET", "synthetic-test-value-01234567890123");
        vi.stubEnv("OPERATOR_PASSWORD", "synthetic-example-password");
        vi.useFakeTimers();
        const session = createSession("operator");
        expect(getSession(session.token, "operator")?.id).toBe(session.id);
        expect(getSession(session.token + "x", "operator")).toBeNull();
        expect(getSession(session.token, "demo")).toBeNull();
        revokeSession(session.id);
        expect(getSession(session.token, "operator")).toBeNull();
        const expiring = createSession("demo");
        vi.setSystemTime(expiring.expiresAt);
        expect(getSession(expiring.token, "demo")).toBeNull();
    });

    it("requires the complete configured origin on writes", () => {
        vi.stubEnv("APP_ORIGIN", "https://inspector.example");
        const request = (origin?: string) =>
            new Request("http://internal:3000/api/inspect", {
                method: "POST",
                headers: origin ? { origin } : {},
            });
        expect(isSameOrigin(request("https://inspector.example"))).toBe(true);
        expect(isSameOrigin(request("http://inspector.example"))).toBe(false);
        expect(isSameOrigin(request("https://other.example"))).toBe(false);
        expect(isSameOrigin(request())).toBe(false);
    });
});
