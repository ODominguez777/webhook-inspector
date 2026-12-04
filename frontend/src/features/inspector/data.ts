"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { ApiError, errorMessage, request } from "./api";

type Resource<T> = {
    path: string;
    revision?: number;
    retry?: number;
    data?: T;
    error?: string;
    denied?: boolean;
};

export function useResource<T>(
    path: string,
    options: {
        interval?: number;
        revision?: number;
        onExpired?: () => void;
        load?: (path: string, options: { signal: AbortSignal }) => Promise<T>;
    } = {},
) {
    const {
        interval = 0,
        revision = 0,
        onExpired,
        load = request<T>,
    } = options;
    const [resource, setResource] = useState<Resource<T>>({ path });
    const [retry, setRetry] = useState(0);
    const expire = useEffectEvent(() => onExpired?.());
    useEffect(() => {
        if (!path) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function refresh(background = false) {
            try {
                if (!background || document.visibilityState === "visible") {
                    const data = await load(path, {
                        signal: controller.signal,
                    });
                    if (!controller.signal.aborted)
                        setResource({ path, revision, retry, data });
                }
            } catch (error) {
                if (controller.signal.aborted) return;
                if (error instanceof ApiError && error.status === 401) expire();
                const accessDenied =
                    error instanceof ApiError &&
                    [401, 403, 404].includes(error.status);
                setResource((previous) => {
                    const samePath = previous.path === path;
                    const denied =
                        accessDenied || (samePath && previous.denied);
                    return {
                        path,
                        revision,
                        retry,
                        data: samePath && !denied ? previous.data : undefined,
                        error: errorMessage(error),
                        denied,
                    };
                });
            } finally {
                if (!controller.signal.aborted && interval)
                    timer = setTimeout(() => refresh(true), interval);
            }
        }
        void refresh();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [path, retry, revision, interval, load]);
    const current = resource.path === path ? resource : { path };
    return {
        ...current,
        loading:
            Boolean(path) &&
            (current.revision !== revision || current.retry !== retry),
        refresh: () => setRetry((number) => number + 1),
    };
}
