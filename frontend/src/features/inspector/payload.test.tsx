// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PayloadView } from "./payload";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("request body presentation", () => {
    it("switches to an unchanged readable payload", () => {
        const text = '{"value":90071992547409931}';
        render(
            <PayloadView
                id="test"
                payload={{ kind: "text", text, size_bytes: text.length }}
                onExpired={() => {}}
            />,
        );
        expect(
            screen.getByRole("region", { name: "Formatted JSON request body" }),
        ).toBeDefined();
        fireEvent.click(screen.getByRole("button", { name: /^Raw$/ }));
        expect(
            screen
                .getByRole("region", { name: "Raw request body" })
                .querySelector("code")?.textContent,
        ).toContain(text);
    });

    it("offers binary and empty downloads without a misleading preview", () => {
        const { rerender } = render(
            <PayloadView
                id="test"
                payload={{ kind: "binary", text: null, size_bytes: 3 }}
                onExpired={() => {}}
            />,
        );
        expect(
            screen.getByRole("heading", { name: "Binary request body" }),
        ).toBeDefined();
        expect(
            screen.getByRole("button", { name: "Download original" }),
        ).toBeDefined();
        expect(screen.queryByRole("region")).toBeNull();
        rerender(
            <PayloadView
                id="test"
                payload={{ kind: "empty", text: null, size_bytes: 0 }}
                onExpired={() => {}}
            />,
        );
        expect(
            screen.getByRole("heading", { name: "Empty request body" }),
        ).toBeDefined();
    });
});

describe("notification rules from a captured request", () => {
    it("prefills a GitLab action and saves the exact typed match and literal message", async () => {
        const text =
            '{"object_kind":"merge_request","object_attributes":{"action":"open"},"changes":[{"draft":true}]}';
        const create = vi.fn(async () =>
            Response.json({ id: "rule" }, { status: 201 }),
        );
        vi.stubGlobal("fetch", create);
        render(
            <PayloadView
                id="event"
                payload={{ kind: "text", text, size_bytes: text.length }}
                onExpired={() => {}}
                onPhoneNotifications={() => {}}
            />,
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Create rule from this event" }),
        );
        const field = screen.getByRole<HTMLSelectElement>("combobox", {
            name: "JSON field",
        });
        expect(field.selectedOptions[0].textContent).toContain(
            "object_attributes.action",
        );
        expect(
            screen.getByRole<HTMLInputElement>("textbox", {
                name: "Exact value (string)",
            }).value,
        ).toBe("open");
        const draft = screen.getByRole<HTMLOptionElement>("option", {
            name: "changes[0].draft",
        });
        fireEvent.change(field, { target: { value: draft.value } });
        fireEvent.change(
            screen.getByRole("combobox", { name: "Exact value (boolean)" }),
            {
                target: { value: "false" },
            },
        );
        fireEvent.change(
            screen.getByRole("textbox", { name: "Notification message" }),
            {
                target: { value: "  Draft changed\n{{draft}}  " },
            },
        );
        fireEvent.click(screen.getByRole("button", { name: "Save rule" }));
        await screen.findByText("Notification rule saved.");
        expect(create).toHaveBeenCalledOnce();
        expect(create).toHaveBeenCalledWith(
            "/api/events/event/notification-rules",
            expect.objectContaining({
                method: "POST",
                body: JSON.stringify({
                    path: ["changes", "0", "draft"],
                    expected: false,
                    message: "Draft changed\n{{draft}}",
                }),
            }),
        );
    });

    it.each([
        "plain text",
        '"nested string"',
        "null",
        '{"list":[]}',
        '{"value":90071992547409931}',
        '{"value":1.0000000000000001}',
        '{"value":1e-400}',
    ])("omits rule creation for unsupported payload %s", (text) => {
        render(
            <PayloadView
                id="event"
                payload={{ kind: "text", text, size_bytes: text.length }}
                onExpired={() => {}}
                onPhoneNotifications={() => {}}
            />,
        );
        expect(
            screen.queryByRole("button", {
                name: "Create rule from this event",
            }),
        ).toBeNull();
    });

    it("rejects rounded number edits and saves equivalent exponent notation", async () => {
        const text = '{"type":1.0000000000000001,"price":1.25e-2}';
        const create = vi.fn(async () =>
            Response.json({ id: "rule" }, { status: 201 }),
        );
        vi.stubGlobal("fetch", create);
        render(
            <PayloadView
                id="event"
                payload={{ kind: "text", text, size_bytes: text.length }}
                onExpired={() => {}}
                onPhoneNotifications={() => {}}
            />,
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Create rule from this event" }),
        );
        expect(screen.queryByRole("option", { name: "type" })).toBeNull();
        const expected = screen.getByRole<HTMLInputElement>("textbox", {
            name: "Exact value (number)",
        });
        expect(expected.value).toBe("0.0125");
        fireEvent.change(
            screen.getByRole("textbox", { name: "Notification message" }),
            { target: { value: "Price changed" } },
        );
        fireEvent.change(expected, {
            target: { value: "1.2500000000000001e-2" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Save rule" }));
        expect(
            screen.getByText(
                "Enter a JSON number within the supported precision.",
            ),
        ).toBeDefined();
        expect(create).not.toHaveBeenCalled();

        fireEvent.change(expected, { target: { value: "1250e-5" } });
        fireEvent.click(screen.getByRole("button", { name: "Save rule" }));
        await screen.findByText("Notification rule saved.");
        expect(create).toHaveBeenCalledOnce();
        expect(create).toHaveBeenCalledWith(
            "/api/events/event/notification-rules",
            expect.objectContaining({
                method: "POST",
                body: JSON.stringify({
                    path: ["price"],
                    expected: 0.0125,
                    message: "Price changed",
                }),
            }),
        );
    });

    it("offers pairing after an unpaired response", async () => {
        const text = '{"type":"invoice.paid"}';
        const openPhoneNotifications = vi.fn();
        vi.stubGlobal("fetch", async () =>
            Response.json(
                { message: "Pair your phone first." },
                { status: 409 },
            ),
        );
        render(
            <PayloadView
                id="event"
                payload={{ kind: "text", text, size_bytes: text.length }}
                onExpired={() => {}}
                onPhoneNotifications={openPhoneNotifications}
            />,
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Create rule from this event" }),
        );
        fireEvent.change(
            screen.getByRole("textbox", { name: "Notification message" }),
            {
                target: { value: "Invoice paid" },
            },
        );
        fireEvent.click(screen.getByRole("button", { name: "Save rule" }));
        fireEvent.click(
            await screen.findByRole("button", {
                name: "Open phone notifications",
            }),
        );
        expect(openPhoneNotifications).toHaveBeenCalledOnce();
    });
});
