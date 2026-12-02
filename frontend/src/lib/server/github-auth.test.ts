import { expect, test } from "vitest";
import { canOpenInspector } from "@/lib/github-auth-state";
import { githubAuthStatus, inspectorAccessFromResponse } from "./github-auth";

test("requires a GitHub identity and verified MFA", () => {
    expect(githubAuthStatus(["github"], "aal1")).toBe("mfa");
    expect(githubAuthStatus(["github"], "aal2")).toBe("verified");
    expect(githubAuthStatus(["email"], "aal2")).toBe("signed-out");
    expect(githubAuthStatus(["github"], undefined)).toBe("signed-out");
});

test("requires both authorized access and any enrolled factor before opening", () => {
    expect(canOpenInspector("mfa", "allowed")).toBe(true);
    expect(canOpenInspector("mfa", "allowed", "enrolled-factor")).toBe(false);
    expect(canOpenInspector("verified", "allowed")).toBe(true);
    expect(canOpenInspector("verified", "forbidden")).toBe(false);
    expect(canOpenInspector("mfa", "mfa-required")).toBe(false);
    expect(canOpenInspector("mfa", "unavailable")).toBe(false);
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
