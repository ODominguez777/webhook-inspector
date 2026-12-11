import { appMode } from "@/lib/server/session";

const maxBodyBytes = 2 * 1024 * 1024;
const bodyTooLarge = Symbol("capture body limit");
const githubHeaders = [
    "content-encoding",
    "content-type",
    "user-agent",
    "x-github-delivery",
    "x-github-event",
    "x-github-hook-id",
    "x-github-hook-installation-target-id",
    "x-github-hook-installation-target-type",
];

export async function POST(
    request: Request,
    { params }: { params: Promise<{ ingestKey: string }> },
) {
    if (
        process.env.WEBHOOK_INGRESS_PROXY_ENABLED !== "true" ||
        appMode() !== "operator"
    )
        return new Response(null, { status: 404 });

    const { ingestKey } = await params;
    if (ingestKey.length !== 64 || /[^0-9a-f]/.test(ingestKey))
        return new Response(null, { status: 404 });

    const signature = request.headers.get("x-hub-signature-256");
    if (!signature || !/^sha256=[0-9a-fA-F]{64}$/.test(signature))
        return new Response(null, { status: 403 });

    if (Number(request.headers.get("content-length")) > maxBodyBytes)
        return new Response(null, { status: 413 });

    const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(8_000),
    ]);
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
        await request.body?.pipeTo(
            new WritableStream<Uint8Array>({
                write(chunk) {
                    length += chunk.byteLength;
                    if (length > maxBodyBytes) throw bodyTooLarge;
                    chunks.push(chunk);
                },
            }),
            { signal },
        );
    } catch (error) {
        if (error === bodyTooLarge) return new Response(null, { status: 413 });
        return new Response(null, { status: signal.aborted ? 408 : 400 });
    }

    const headers = new Headers({ "x-hub-signature-256": signature });
    for (const name of githubHeaders) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
    }

    try {
        const target = new URL(
            `/webhooks/${ingestKey}`,
            process.env.BACKEND_URL,
        );
        const upstream = await fetch(target, {
            method: "POST",
            body: Buffer.concat(chunks, length),
            headers,
            redirect: "error",
            cache: "no-store",
            signal,
        });
        void upstream.body?.cancel().catch(() => {});
        const { status } = upstream;
        return new Response(null, {
            status: [202, 403, 404, 413, 500].includes(status) ? status : 502,
        });
    } catch {
        return new Response(null, { status: 502 });
    }
}
