// @vitest-environment jsdom

import {
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { OrganizationMembers } from "./members";

vi.mock("./dialog", () => ({
    Dialog: ({ title, children }: { title: string; children: ReactNode }) => (
        <section aria-label={title}>{children}</section>
    ),
}));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it("creates an invitation for selected environments and revokes the pending link", async () => {
    const organizationId = "org-first";
    const root = `/api/organizations/${organizationId}`;
    const email = "developer@example.test";
    const token = "a".repeat(64);
    let pending = false;
    const fetch = vi.fn(async (path: string, options?: RequestInit) => {
        if (path === `${root}/invitations/pending/revoke`) {
            pending = false;
            return new Response(null, { status: 204 });
        }
        if (options?.method === "POST") {
            pending = true;
            return Response.json({
                invitation_token: token,
                email_status: "failed",
            });
        }
        return Response.json({
            current_member_id: "self",
            members: [
                {
                    id: "self",
                    email: null,
                    role: "administrator",
                    environment_ids: [],
                    expires_at: null,
                },
            ],
            invitations: pending
                ? [
                      {
                          id: "pending",
                          email,
                          role: "developer",
                          environment_ids: ["staging"],
                          expires_at: "2026-12-04T12:00:00Z",
                      },
                  ]
                : [],
        });
    });
    vi.stubGlobal("fetch", fetch);
    render(
        <OrganizationMembers
            invitationEmailEnabled
            organizations={[{ id: organizationId, name: "First Org" }]}
            initialOrganizationId={organizationId}
            environments={[
                {
                    id: "staging",
                    name: "Staging",
                    project_id: "payments",
                    project_name: "Payments",
                    organization_id: organizationId,
                    organization_name: "First Org",
                },
                {
                    id: "private",
                    name: "Production",
                    project_id: "other-project",
                    project_name: "Other project",
                    organization_id: "org-second",
                    organization_name: "Second Org",
                },
            ]}
            onClose={() => {}}
            onExpired={() => {}}
        />,
    );
    fireEvent.click(
        await screen.findByRole("button", { name: "New invitation" }),
    );
    fireEvent.change(screen.getByLabelText("Verified GitHub email"), {
        target: { value: email },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create link" }));
    expect(
        await screen.findByText("Choose between 1 and 50 environments."),
    ).toBeDefined();
    expect(screen.queryByRole("checkbox", { name: /Production/ })).toBeNull();
    fireEvent.click(
        screen.getByRole("checkbox", { name: "Payments / Staging" }),
    );
    fireEvent.click(
        screen.getByRole("checkbox", { name: "Send invitation by email" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create link" }));
    const link =
        await screen.findByLabelText<HTMLInputElement>("Invitation link");
    expect(new URL(link.value).hash).toBe(`#token=${token}`);
    expect(
        screen.getByText(/Email submission could not be confirmed/),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeDefined();
    expect(fetch).toHaveBeenCalledWith(
        `${root}/invitations`,
        expect.objectContaining({
            body: JSON.stringify({
                email,
                role: "developer",
                environment_ids: ["staging"],
                send_email: true,
            }),
        }),
    );
    fireEvent.click(
        await screen.findByRole("button", {
            name: `Revoke invitation for ${email}`,
        }),
    );
    fireEvent.click(
        screen.getByRole("button", { name: `Confirm revoke for ${email}` }),
    );
    expect(await screen.findByText("Invitation revoked.")).toBeDefined();
    await waitFor(() =>
        expect(screen.queryByLabelText("Invitation link")).toBeNull(),
    );
});

it("updates a member's role and replaces their environment grants", async () => {
    const organizationId = "payments-org";
    const root = `/api/organizations/${organizationId}/members`;
    const member = {
        id: "member",
        email: "member@example.test",
        role: "maintainer",
        environment_ids: ["staging"],
        expires_at: null,
    };
    const fetch = vi.fn(async (path: string, options?: RequestInit) => {
        if (path === `${root}/member` && options?.method === "PUT") {
            Object.assign(member, JSON.parse(String(options.body)));
            return new Response(null, { status: 204 });
        }
        return Response.json({
            current_member_id: "self",
            members: [
                member,
                {
                    id: "self",
                    email: null,
                    role: "administrator",
                    environment_ids: [],
                    expires_at: null,
                },
            ],
            invitations: [],
        });
    });
    vi.stubGlobal("fetch", fetch);
    render(
        <OrganizationMembers
            organizations={[{ id: organizationId, name: "Payments" }]}
            initialOrganizationId={organizationId}
            environments={[
                { id: "staging", name: "Staging", organizationId },
                { id: "sandbox", name: "Sandbox", organizationId },
                { id: "private", name: "Private", organizationId: "other" },
            ].map(({ id, name, organizationId }) => ({
                id,
                name,
                project_id: "payments",
                project_name: "Payments",
                organization_id: organizationId,
                organization_name: "Payments",
            }))}
            onClose={() => {}}
            onExpired={() => {}}
        />,
    );

    fireEvent.click(
        await screen.findByRole("button", {
            name: "Edit access for member@example.test",
        }),
    );
    expect(
        screen.getAllByRole("button", { name: /Edit access for/ }),
    ).toHaveLength(1);
    const role = screen.getByRole<HTMLSelectElement>("combobox", {
        name: "Role",
    });
    const staging = screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Payments / Staging",
    });
    const sandbox = screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Payments / Sandbox",
    });
    expect(role.value).toBe("maintainer");
    expect(staging.checked).toBe(true);
    expect(sandbox.checked).toBe(false);
    expect(
        screen.queryByRole("checkbox", { name: "Payments / Private" }),
    ).toBeNull();

    fireEvent.change(role, { target: { value: "developer" } });
    fireEvent.click(staging);
    fireEvent.click(sandbox);
    fireEvent.click(screen.getByRole("button", { name: "Save access" }));

    expect(
        await screen.findByText("Developer · Payments / Sandbox"),
    ).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe(
        "Member access updated.",
    );
    expect(screen.queryByRole("combobox", { name: "Role" })).toBeNull();
});

it("shows the selected organization's audit and hides it on denied refresh", async () => {
    let permitted = true;
    const fetch = vi.fn(async (path: string) => {
        if (path === "/api/organizations/payments/audit") {
            if (!permitted)
                return Response.json(
                    { message: "Access denied" },
                    { status: 403 },
                );
            return Response.json({
                entries: [
                    {
                        id: "entry",
                        actor_id: "admin-id",
                        resource_id: "member-id",
                        action: "member_access_updated",
                        occurred_at: "2026-12-04T00:00:00Z",
                        previous_role: "administrator",
                        new_role: "developer",
                        previous_environment_ids: [],
                        new_environment_ids: ["staging"],
                    },
                ],
            });
        }
        return Response.json({
            current_member_id: "admin-id",
            members: [],
            invitations: [],
        });
    });
    vi.stubGlobal("fetch", fetch);
    render(
        <OrganizationMembers
            organizations={[{ id: "payments", name: "Payments" }]}
            initialOrganizationId="payments"
            environments={[
                {
                    id: "staging",
                    name: "Staging",
                    project_id: "checkout",
                    project_name: "Checkout",
                    organization_id: "payments",
                    organization_name: "Payments",
                },
            ]}
            onClose={() => {}}
            onExpired={() => {}}
        />,
    );
    fireEvent.click(screen.getByRole("button", { name: "View audit log" }));
    expect(await screen.findByText("Member access updated")).toBeDefined();
    expect(screen.getByText(/developer \(Checkout \/ Staging\)/)).toBeDefined();
    permitted = false;
    fireEvent.click(screen.getByRole("button", { name: "Refresh audit log" }));
    expect(await screen.findByText("Access denied")).toBeDefined();
    expect(screen.queryByText("Member access updated")).toBeNull();
});
