// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PayloadView } from "./payload";

afterEach(cleanup);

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
