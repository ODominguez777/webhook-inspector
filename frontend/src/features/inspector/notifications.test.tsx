// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { NotificationSettings } from "./notifications";

vi.mock("./dialog", () => ({
    Dialog: ({ title, children }: { title: string; children: ReactNode }) => (
        <section aria-label={title}>{children}</section>
    ),
}));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it("pairs an ntfy subscription, saves selected events, and disconnects all devices", async () => {
    const topic = "webhook-inspector-fixture";
    const empty = {
        server: "https://ntfy.sh",
        topic: null,
        paired: false,
        events: [],
    };
    const pending = { ...empty, topic };
    const paired = { ...pending, paired: true };
    const requests: unknown[] = [];
    vi.stubGlobal("fetch", async (path: string, options?: RequestInit) => {
        if (path === "/api/notifications/rules" && !options?.method)
            return Response.json([]);
        expect(path).toBe("/api/notifications");
        if (options?.method !== "POST") return Response.json(empty);
        const data = JSON.parse(options.body as string);
        requests.push(data);
        switch (data.action) {
            case "create":
            case "send_code":
                return Response.json(pending);
            case "confirm":
                return Response.json(paired);
            case "save":
                return Response.json({ ...paired, events: data.events });
            case "disconnect":
                return Response.json(empty);
            default:
                return Response.json({}, { status: 400 });
        }
    });
    const copy = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText: copy } });

    render(<NotificationSettings onClose={() => {}} onExpired={() => {}} />);
    const download = await screen.findByText("Get the ntfy app");
    fireEvent.click(download);
    expect(
        screen
            .getByRole("img", { name: "QR code for downloading ntfy" })
            .getAttribute("src"),
    ).toMatch(/^data:image\/svg\+xml,/);
    expect(screen.queryByRole("link", { name: "Open in ntfy" })).toBeNull();

    fireEvent.click(
        await screen.findByRole("button", { name: "Create topic" }),
    );
    const openNtfy = await screen.findByRole("link", { name: "Open in ntfy" });
    expect(openNtfy.getAttribute("href")).toBe(
        `ntfy://ntfy.sh/${topic}?display=Webhook+Inspector`,
    );
    expect(
        screen
            .getByRole("img", { name: "QR code for subscribing in ntfy" })
            .getAttribute("src"),
    ).toMatch(/^data:image\/svg\+xml,/);
    const input = await screen.findByRole<HTMLInputElement>("textbox", {
        name: "Topic",
    });
    expect(input.value).toBe(topic);
    fireEvent.click(screen.getByRole("button", { name: "Copy topic" }));
    await screen.findByText("Topic copied.");
    expect(copy).toHaveBeenCalledWith(topic);
    fireEvent.click(screen.getByRole("button", { name: "Send pairing code" }));
    await screen.findByText("Pairing code sent. Check the ntfy app.");
    fireEvent.change(screen.getByRole("textbox", { name: "Pairing code" }), {
        target: { value: "a1b2c3d4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm pairing" }));

    const github = await screen.findByRole<HTMLInputElement>("checkbox", {
        name: "GitHub pull request opened",
    });
    expect(
        screen.getByText("Connect another phone").closest("details")?.open,
    ).toBe(false);
    expect(github.checked).toBe(false);
    fireEvent.click(github);
    fireEvent.click(
        screen.getByRole("checkbox", { name: "GitLab merge request merged" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save events" }));
    await screen.findByText("Notification preferences saved.");
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await screen.findByRole("button", { name: "Create topic" });
    expect(requests).toEqual([
        { action: "create" },
        { action: "send_code" },
        { action: "confirm", code: "a1b2c3d4" },
        { action: "save", events: ["github_pr_opened", "gitlab_mr_merged"] },
        { action: "disconnect" },
    ]);
});

it("lists paired notification rules and can pause and resume them", async () => {
    const rule = {
        id: "rule",
        endpoint_name: "Payments",
        path: ["type"],
        expected: "invoice.paid",
        message: "Invoice paid",
        enabled: true,
    };
    const update = vi.fn(async (path: string, options?: RequestInit) => {
        if (path === "/api/notifications")
            return Response.json({
                server: "https://ntfy.sh",
                topic: "test",
                paired: true,
                events: [],
            });
        if (path === "/api/notifications/rules") return Response.json([rule]);
        expect(path).toBe("/api/notifications/rules/rule");
        expect(options?.method).toBe("PUT");
        rule.enabled = JSON.parse(options?.body as string).enabled;
        return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", update);

    render(<NotificationSettings onClose={() => {}} onExpired={() => {}} />);
    await screen.findByRole("heading", { name: "Your rules" });
    await screen.findByText('type = "invoice.paid"');
    fireEvent.click(
        screen.getByRole("button", { name: "Pause rule: Invoice paid" }),
    );
    fireEvent.click(
        await screen.findByRole("button", {
            name: "Resume rule: Invoice paid",
        }),
    );
    await screen.findByRole("button", { name: "Pause rule: Invoice paid" });
    expect(
        update.mock.calls
            .filter(([path]) => path.endsWith("/rule"))
            .map(([, request]) => request?.body),
    ).toEqual(['{"enabled":false}', '{"enabled":true}']);
});

it("shows private ntfy account setup without putting credentials in the app link", async () => {
    vi.stubGlobal("fetch", async () =>
        Response.json({
            server: "https://ntfy.example.test:8443",
            requires_account: true,
            topic: "whi-0123456789abcdef0123456789abcdef",
            paired: false,
            events: [],
        }),
    );
    render(<NotificationSettings onClose={() => {}} onExpired={() => {}} />);

    await screen.findByText(/Sign in to the private ntfy server/);
    const link = screen.getByRole("link", { name: "Open in ntfy" });
    expect(link.getAttribute("href")).toBe(
        "ntfy://ntfy.example.test:8443/whi-0123456789abcdef0123456789abcdef?display=Webhook+Inspector",
    );
    expect(screen.queryByText(/Anyone with the topic/)).toBeNull();
});
