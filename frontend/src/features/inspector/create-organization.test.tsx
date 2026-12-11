// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CreateOrganization } from "./create-organization";
import { OwnerOrganizations } from "./owner-organizations";

vi.mock("./dialog", () => ({
    Dialog: ({ title, children }: { title: string; children: ReactNode }) => (
        <section aria-label={title}>{children}</section>
    ),
}));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it("issues a manual replacement without creating a second organization or sending email", async () => {
    const token = "e".repeat(64);
    const fetch = vi.fn(async () =>
        Response.json({ invitation_token: token }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetch);
    render(
        <CreateOrganization
            invitationEmailEnabled
            onClose={() => {}}
            onExpired={() => {}}
        />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reissue a link" }));
    fireEvent.change(screen.getByLabelText("Organization name"), {
        target: { value: "Pilot" },
    });
    fireEvent.change(screen.getByLabelText("First administrator’s email"), {
        target: { value: "admin@example.test" },
    });
    fireEvent.click(
        screen.getByRole("button", { name: "Create replacement link" }),
    );

    const link = await screen.findByRole<HTMLInputElement>("textbox", {
        name: "Invitation link",
    });
    const invitationUrl = new URL(link.value);
    expect(invitationUrl.pathname).toBe("/invite");
    expect(new URLSearchParams(invitationUrl.hash.slice(1)).get("token")).toBe(
        token,
    );
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
        "/api/installation/reissue-initial-invitation",
        expect.objectContaining({
            method: "POST",
            body: JSON.stringify({
                name: "Pilot",
                email: "admin@example.test",
            }),
        }),
    );
});

it("requires the owner's confirmation and reason before issuing a recovery invitation", async () => {
    const token = "e".repeat(64);
    const fetch = vi.fn(async () => Response.json({ invitation_token: token }));
    vi.stubGlobal("fetch", fetch);
    render(
        <CreateOrganization
            invitationEmailEnabled
            onClose={() => {}}
            onExpired={() => {}}
        />,
    );
    fireEvent.click(
        screen.getByRole("button", { name: "Recover an administrator" }),
    );
    fireEvent.change(screen.getByLabelText("Organization name"), {
        target: { value: "Pilot" },
    });
    fireEvent.change(screen.getByLabelText("Representative’s GitHub email"), {
        target: { value: "representative@example.test" },
    });
    fireEvent.change(screen.getByLabelText("Recovery reason"), {
        target: { value: "administrator_departed" },
    });
    const submit = screen.getByRole<HTMLButtonElement>("button", {
        name: "Create recovery link",
    });
    expect(submit.disabled).toBe(true);
    fireEvent.click(
        screen.getByRole("checkbox", {
            name: "The organization authorized this representative.",
        }),
    );
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await screen.findByRole("textbox", { name: "Invitation link" });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
        "/api/installation/recover-organization",
        expect.objectContaining({
            body: JSON.stringify({
                name: "Pilot",
                email: "representative@example.test",
                reason: "administrator_departed",
                representative_authorized: true,
            }),
        }),
    );
});

it("opens a replacement for the selected organization with its current recipient", async () => {
    const fetch = vi.fn(async () =>
        Response.json({ invitation_token: "e".repeat(64) }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetch);
    const props = {
        invitationEmailEnabled: false,
        onClose: () => {},
        onExpired: () => {},
        reissueOrganization: { name: "Pilot", email: "admin@example.test" },
    };
    render(<CreateOrganization {...props} />);
    const name = screen.getByLabelText<HTMLInputElement>("Organization name");
    expect(name.value).toBe("Pilot");
    expect(name.readOnly).toBe(true);
    expect(
        screen.getByLabelText<HTMLInputElement>("First administrator’s email")
            .value,
    ).toBe("admin@example.test");
    fireEvent.click(
        screen.getByRole("button", { name: "Create replacement link" }),
    );
    await screen.findByRole("textbox", { name: "Invitation link" });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
        "/api/installation/reissue-initial-invitation",
        expect.objectContaining({
            method: "POST",
            body: JSON.stringify({
                name: "Pilot",
                email: "admin@example.test",
            }),
        }),
    );
});

it("shows the owner's organization states and opens reissue for the pending row", async () => {
    const fetch = vi.fn(async () =>
        Response.json([
            {
                id: "pending",
                name: "Pilot",
                has_administrator: false,
                invitation_pending: true,
                reissue_email: "admin@example.test",
            },
            {
                id: "assigned",
                name: "Active team",
                has_administrator: true,
                invitation_pending: false,
                reissue_email: null,
            },
        ]),
    );
    vi.stubGlobal("fetch", fetch);
    render(
        <OwnerOrganizations
            invitationEmailEnabled={false}
            onClose={() => {}}
            onExpired={() => {}}
        />,
    );
    expect(await screen.findByText("Invitation pending")).toBeDefined();
    expect(screen.getByText("Administrator assigned")).toBeDefined();
    expect(
        screen.getAllByRole("button", { name: /reissue link/i }),
    ).toHaveLength(1);
    fireEvent.click(
        screen.getByRole("button", { name: "Reissue link for Pilot" }),
    );
    expect(
        screen.getByLabelText<HTMLInputElement>("Organization name").value,
    ).toBe("Pilot");
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
        "/api/installation/organizations",
        expect.objectContaining({ cache: "no-store" }),
    );
});
