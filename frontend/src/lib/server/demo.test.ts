import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { inspectDemo } from "./demo";

it("keeps fixture reads and the first replay available after read-only visits", () => {
    const expiresAt = Date.now() + 60_000;
    const list = { path: "/api/events", resource: "events" } as const;
    for (let visit = 0; visit <= 1000; visit++) {
        expect(
            inspectDemo(list, { id: randomUUID(), expiresAt }, "GET").status,
        ).toBe(200);
    }

    const id = "e72eb819-2323-459a-a38f-b477583e3290";
    const session = { id: randomUUID(), expiresAt };
    expect(
        inspectDemo(
            { path: `/api/events/${id}/replay`, resource: "replay", id },
            session,
            "POST",
            {
                replay_key: randomUUID(),
            },
        ).status,
    ).toBe(202);
});
