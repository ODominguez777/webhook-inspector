import "server-only";
import { NextResponse } from "next/server";

const privateHeaders = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
};

export function json(data: unknown, status = 200): NextResponse {
    return NextResponse.json(data, { status, headers: privateHeaders });
}

export function problem(status: number, message: string): NextResponse {
    return json({ message }, status);
}

export function empty(status = 204, headers?: HeadersInit): NextResponse {
    return new NextResponse(null, {
        status,
        headers: { ...privateHeaders, ...headers },
    });
}

export function attachment(body: BodyInit | null, eventId: string): Response {
    return new Response(body, {
        headers: {
            ...privateHeaders,
            "Content-Type": "application/octet-stream",
            "Content-Disposition": `attachment; filename="event-${eventId}.bin"`,
        },
    });
}

export async function readJson(request: Request): Promise<unknown> {
    if (
        !request.headers
            .get("content-type")
            ?.toLowerCase()
            .startsWith("application/json") ||
        !request.body
    ) {
        throw new Error("Expected JSON body");
    }
    const reader = request.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return JSON.parse(text + decoder.decode()) as unknown;
            length += value.length;
            if (length > 8192) throw new Error("JSON body exceeds limit");
            text += decoder.decode(value, { stream: true });
        }
    } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }
}

export function field(value: unknown, key: string): unknown {
    return value && typeof value === "object" && Object.hasOwn(value, key)
        ? (value as Record<string, unknown>)[key]
        : undefined;
}

export function safeReturn(path: unknown): string {
    return typeof path === "string" && /^\/events\/[\da-f-]{36}$/i.test(path)
        ? path
        : "/";
}
