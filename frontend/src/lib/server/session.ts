import "server-only";
import {
    createHash,
    createHmac,
    randomUUID,
    timingSafeEqual,
} from "node:crypto";
import { isIP } from "node:net";
import { NextResponse } from "next/server";
import { uuidPattern } from "@/lib/contracts";

export type AppMode = "operator" | "demo";

type Session = { id: string; expiresAt: number };
const runtime = globalThis as typeof globalThis & {
    webhookOperatorSessions?: Map<string, number>;
};
const liveOperators = (runtime.webhookOperatorSessions ??= new Map());
const maxOperatorSessions = 256;
const lifetimes: Record<AppMode, number> = {
    operator: 8 * 60 * 60,
    demo: 30 * 60,
};
let loginWindowStart = 0;
const loginAttempts = new Map<string, number>();

export function appMode(): AppMode {
    const mode = process.env.APP_MODE || "operator";
    if (mode !== "operator" && mode !== "demo")
        throw new Error("Invalid APP_MODE");
    return mode;
}

function secureCookie(): boolean {
    return process.env.ALLOW_INSECURE_HTTP !== "true";
}

export function sessionName(mode: AppMode): string {
    return `${secureCookie() ? "__Host-" : ""}wi-${mode}`;
}

function sign(message: string, mode: AppMode): Buffer {
    const secret = process.env.SESSION_SECRET;
    if (!secret || Buffer.byteLength(secret) < 32)
        throw new Error("SESSION_SECRET must be at least 32 bytes");
    const mac = createHmac("sha256", secret);
    mac.update(mode).update("\0");
    if (mode === "operator")
        mac.update(process.env.OPERATOR_PASSWORD || "").update("\0");
    return mac.update(message).digest();
}

export function createSession(mode: AppMode): Session & { token: string } {
    const now = Date.now();
    const id = randomUUID();
    const expiresAt = now + lifetimes[mode] * 1000;
    const message = `${id}.${expiresAt}`;
    const token = `${message}.${sign(message, mode).toString("base64url")}`;
    if (mode === "operator") {
        for (const [key, expiresAt] of liveOperators)
            if (expiresAt <= now) liveOperators.delete(key);
        const oldest = liveOperators.keys().next().value;
        if (liveOperators.size >= maxOperatorSessions && oldest)
            liveOperators.delete(oldest);
        liveOperators.set(id, expiresAt);
    }
    return { id, expiresAt, token };
}

export function getSession(
    token: string | undefined,
    mode: AppMode,
): Session | null {
    if (!token || token.length > 100) return null;
    const [id, expiration, signature, unexpected] = token.split(".");
    if (
        unexpected !== undefined ||
        !uuidPattern.test(id) ||
        !/^\d{13}$/.test(expiration) ||
        !/^[\w-]{43}$/.test(signature)
    )
        return null;
    const expiresAt = Number(expiration);
    if (expiresAt <= Date.now()) return null;
    const expected = sign(`${id}.${expiration}`, mode).toString("base64url");
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
        return null;
    if (mode === "operator" && liveOperators.get(id) !== expiresAt) return null;
    return { id, expiresAt };
}

export function revokeSession(id: string): void {
    liveOperators.delete(id);
}

export function setSessionCookie(
    response: NextResponse,
    mode: AppMode,
    token: string,
): void {
    response.cookies.set(sessionName(mode), token, {
        httpOnly: true,
        secure: secureCookie(),
        sameSite: "strict",
        path: "/",
        maxAge: token ? lifetimes[mode] : 0,
    });
}

export function isSameOrigin(request: Request): boolean {
    const host = request.headers.get("host");
    const directOrigin = host
        ? `${secureCookie() ? "https" : "http"}://${host}`
        : null;
    const origin = process.env.APP_ORIGIN || directOrigin;
    if (!origin || request.headers.get("sec-fetch-site") === "cross-site")
        return false;
    return request.headers.get("origin") === origin;
}

export function passwordMatches(password: unknown): boolean {
    const valid = process.env.OPERATOR_PASSWORD;
    if (!valid || valid.length < 12)
        throw new Error("OPERATOR_PASSWORD must be at least 12 characters");
    if (typeof password !== "string") return false;
    const hash = (value: string) => createHash("sha256").update(value).digest();
    return timingSafeEqual(hash(password), hash(valid));
}

export function loginRejection(request: Request): 429 | 503 | undefined {
    let client = "loopback";
    if (process.env.TRUST_PROXY_CLIENT_IP === "true") {
        const address = request.headers.get("x-real-ip");
        if (!address || !isIP(address)) return 503;
        client = address;
    }

    const now = Date.now();
    if (now - loginWindowStart >= 60_000) {
        loginWindowStart = now;
        loginAttempts.clear();
    }
    const count = loginAttempts.get(client) ?? 0;
    if (count >= 10) return 429;
    if (count === 0 && loginAttempts.size >= 4096) {
        const oldest = loginAttempts.keys().next().value;
        if (oldest) loginAttempts.delete(oldest);
    }
    loginAttempts.set(client, count + 1);
}
