export class ApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
        this.name = "ApiError";
    }
}

export async function request<T>(
    path: string,
    options: {
        method?: "POST" | "PUT";
        data?: unknown;
        signal?: AbortSignal;
    } = {},
): Promise<T> {
    const response = await fetch(path, {
        cache: "no-store",
        method: options.method,
        headers:
            options.data === undefined
                ? undefined
                : { "Content-Type": "application/json" },
        body:
            options.data === undefined
                ? undefined
                : JSON.stringify(options.data),
        signal: options.signal,
    });
    if (!response.ok) {
        const error = await response.json().catch(() => null);
        const fallback =
            response.status === 429
                ? "Too many attempts. Try again in a minute."
                : "The request could not be completed. Try again.";
        throw new ApiError(response.status, error?.message || fallback);
    }
    return response.status === 204 ? (undefined as T) : response.json();
}

export function errorMessage(error: unknown): string {
    return error instanceof ApiError
        ? error.message
        : "The connection was interrupted. Try again.";
}
