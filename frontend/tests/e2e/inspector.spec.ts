import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const detailUrl = "/events/e2bc2e0d-b792-4140-a927-b81e76e8d7b7";
const archiveDetailUrl = "/events/74a54a18-117f-4435-997e-d982c9f9dbe7";
const operatorOrigin = "http://127.0.0.1:4311";
const demoUrl = "http://127.0.0.1:4312";

test("operator authenticates, inspects exact data, configures forwarding and replays", async ({
    page,
    context,
}) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    for (const path of [
        "/api/events",
        "/api/endpoints",
        "/api/environments",
        `/api${detailUrl}/body`,
        `/api${detailUrl}/attempts`,
    ]) {
        expect((await page.request.get(path)).status()).toBe(401);
    }
    expect(
        (
            await page.request.post(`/api${detailUrl}/replay`, { data: {} })
        ).status(),
    ).toBe(403);
    expect(
        (
            await page.request.post(`/api${detailUrl}/replay`, {
                headers: { origin: operatorOrigin },
                data: {},
            })
        ).status(),
    ).toBe(401);
    await page.goto(detailUrl);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page
        .getByLabel("Operator password")
        .fill("incorrect-example-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(
        page.getByRole("region", { name: "Sign in" }).getByRole("alert"),
    ).toHaveText("The operator password is incorrect.");
    await page.getByLabel("Operator password").fill("example-local-passphrase");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(detailUrl);
    await expect(
        page
            .getByRole("navigation", { name: "Captured events" })
            .getByRole("link"),
    ).toHaveCount(2);
    await expect(
        page.getByRole("region", { name: "Formatted JSON request body" }),
    ).toContainText("90071992547409931");
    const cookie = (await context.cookies()).find(
        ({ name }) => name === "wi-operator",
    );
    expect(cookie).toMatchObject({
        httpOnly: true,
        sameSite: "Strict",
        secure: false,
    });
    expect(await page.evaluate(() => document.cookie)).not.toContain(
        "wi-operator",
    );
    expect(
        (
            await page.request.post(`/api${detailUrl}/replay`, {
                headers: { origin: "https://different.example" },
                data: {},
            })
        ).status(),
    ).toBe(403);
    for (const response of [
        await page.request.get("/api/events"),
        await page.request.get(`/api${detailUrl}/body`),
    ])
        expect(response.headers()["cache-control"]).toContain("no-store");

    await page.getByRole("button", { name: "Raw", exact: true }).click();
    await expect(
        page.getByRole("region", { name: "Raw request body" }),
    ).toContainText('{ "branch": "stable"');
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download original" }).click();
    const download = await downloadPromise;
    expect(await readFile(await download.path())).toEqual(
        Buffer.from(' { "branch": "stable", "count": 90071992547409931 }\n'),
    );

    await page.getByRole("tab", { name: "Payload" }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("tab", { name: "Headers" })).toBeFocused();
    await expect(
        page.getByRole("rowheader", { name: "x-test", exact: true }),
    ).toHaveCount(2);
    await expect(page.getByRole("cell", { name: "Redacted" })).toBeVisible();
    await expect(page.getByText("Base64", { exact: true })).toBeVisible();
    await expect(
        page.getByText("The destination may have processed this request.", {
            exact: true,
        }),
    ).toBeVisible();

    await page.getByRole("tab", { name: "Delivery" }).click();
    await page.getByRole("button", { name: "Show older attempts" }).click();
    await expect(page.getByText("HTTP 503")).toBeVisible();

    await page.getByRole("button", { name: "Endpoint settings" }).click();
    const settings = page.getByRole("dialog", { name: "Endpoint settings" });
    await expect(
        settings.getByLabel("Webhook URL", { exact: true }),
    ).toHaveValue("http://127.0.0.1:4313/webhooks/synthetic-ci-ingest-key");
    await settings.getByRole("button", { name: "Copy URL" }).click();
    await expect(
        settings.getByRole("button", { name: "Copied" }),
    ).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
        "/webhooks/synthetic-ci-ingest-key",
    );
    await settings
        .getByLabel("Destination URL")
        .fill("https://new.example.test/recovered");
    await settings.getByLabel("Enable forwarding").uncheck();
    await settings.getByRole("button", { name: "Save destination" }).click();
    await expect(settings.getByText("Saved", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).not.toBeVisible();
    await expect(
        page.getByText("Forwarding disabled", { exact: true }),
    ).toBeVisible();
    const remoteChange = await page.request.put(
        "/api/endpoints/f12ee2a9-3c32-4148-8b60-bf92474d194f/destination",
        {
            headers: { origin: operatorOrigin },
            data: {
                url: "https://new.example.test/updated-in-another-tab",
                enabled: true,
            },
        },
    );
    expect(remoteChange.ok()).toBe(true);
    await page.getByRole("button", { name: "Replay", exact: true }).click();
    const confirmation = page.getByRole("dialog", {
        name: "Replay this webhook?",
    });
    await expect(confirmation).toContainText(
        "https://new.example.test/updated-in-another-tab",
    );
    await confirmation.getByRole("button", { name: "Queue replay" }).click();
    await expect(
        page.getByRole("tabpanel").getByText("HTTP 204"),
    ).toBeVisible();
    await expect(
        page.getByRole("tabpanel").getByText("Unknown", { exact: true }),
    ).toBeVisible();
    await expect(
        page.getByRole("tabpanel").getByText("HTTP 503"),
    ).toBeVisible();

    await page.getByRole("button", { name: "Endpoint settings" }).click();
    await settings.getByRole("button", { name: "New endpoint" }).click();
    await settings.getByLabel("Endpoint name").fill("Synthetic provisioning");
    await settings.getByRole("button", { name: "Create endpoint" }).click();
    await expect(
        settings.getByLabel("Selected endpoint").locator("option:checked"),
    ).toHaveText(
        "Synthetic provisioning — Default organization / Default application / Unassigned",
    );
    const urlField = settings.getByLabel("Webhook URL", { exact: true });
    await expect(urlField).toHaveValue(/\/webhooks\/synthetic-/);
    const oldUrl = await urlField.inputValue();
    const oldKey = oldUrl.split("/").at(-1);
    const newKey = "z".repeat(43);
    let rotations = 0;
    await page.route("**/api/endpoints/*/rotate-key", async (route) => {
        rotations += 1;
        expect(route.request().method()).toBe("POST");
        expect(route.request().postDataJSON()).toEqual({ current_key: oldKey });
        await route.fulfill({ json: { ingest_key: newKey } });
    });
    const replaceWebhookUrl = settings.getByRole("button", {
        name: "Replace webhook URL",
    });
    await replaceWebhookUrl.click();
    await expect(
        settings.getByText(/current URL will stop accepting webhooks/),
    ).toBeVisible();
    await settings.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(urlField).toHaveValue(oldUrl);
    expect(rotations).toBe(0);
    await replaceWebhookUrl.click();
    await settings
        .getByRole("button", { name: "Replace URL", exact: true })
        .click();
    await expect(urlField).toHaveValue(
        `${oldUrl.slice(0, oldUrl.lastIndexOf("/") + 1)}${newKey}`,
    );
    expect(rotations).toBe(1);
    await settings.getByRole("button", { name: "Close dialog" }).click();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    expect((await page.request.get("/api/events")).status()).toBe(401);
    expect(
        (
            await page.request.get("/api/events", {
                headers: { cookie: `${cookie?.name}=${cookie?.value}` },
            })
        ).status(),
    ).toBe(401);
});

test("waits for the capture endpoint from an older event before enabling its settings", async ({
    page,
}) => {
    await page.goto(archiveDetailUrl);
    await page.getByLabel("Operator password").fill("example-local-passphrase");
    await page.getByRole("button", { name: "Sign in" }).click();

    await page.getByRole("button", { name: "Configure", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Endpoint settings" });
    const endpoint = settings.getByLabel("Selected endpoint");
    await expect(endpoint).toHaveValue("");
    await expect(
        settings.getByLabel("Webhook URL", { exact: true }),
    ).toHaveCount(0);
    await expect(settings.getByLabel("Endpoint environment")).toHaveCount(0);
    await settings.getByRole("button", { name: "Load more endpoints" }).click();
    await expect(endpoint.locator("option:checked")).toHaveText(
        "Build notifications — Default organization / Default application / Archive",
    );
    await expect(
        endpoint.locator("option", {
            hasText:
                "Build notifications — Default organization / Default application / Unassigned",
        }),
    ).toHaveCount(1);
    await expect(
        settings.getByLabel("Webhook URL", { exact: true }),
    ).toHaveValue(/\/webhooks\/synthetic-archive-ingest-key$/);
});

test("first endpoint setup does not show settings for an endpoint that does not exist", async ({
    page,
}) => {
    await page.route(operatorOrigin + "/api/events", (route) =>
        route.fulfill({ json: { events: [] } }),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(operatorOrigin + "/api/endpoints", async (route) => {
        await gate;
        await route.fulfill({ json: { endpoints: [], next_after: null } });
    });
    await page.goto("/");
    await page.getByLabel("Operator password").fill("example-local-passphrase");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("button", { name: "Endpoint settings" }).click();
    const settings = page.getByRole("dialog", { name: "Endpoint settings" });
    try {
        await expect(
            settings.getByRole("status", { name: "Loading endpoints" }),
        ).toBeVisible();
        await expect(
            settings.getByRole("heading", { name: "Webhook URL" }),
        ).toHaveCount(0);
        await expect(
            settings.getByRole("heading", { name: "Forwarding" }),
        ).toHaveCount(0);
    } finally {
        release();
    }
    await expect(
        settings.getByRole("heading", { name: "No capture endpoints yet" }),
    ).toBeVisible();
    await settings.getByRole("button", { name: "Close dialog" }).click();
    await expect(
        page.getByRole("button", { name: "Set up an endpoint" }),
    ).toBeVisible();
});

test("organizes existing endpoints and their captured events by environment", async ({
    page,
}) => {
    await page.goto("/");
    await page.getByLabel("Operator password").fill("example-local-passphrase");
    await page.getByRole("button", { name: "Sign in" }).click();

    const filter = page.getByRole("button", { name: /^Filter by environment/ });
    const picker = page.getByRole("dialog", { name: "Filter by environment" });
    const choose = async (name: string) => {
        await filter.click();
        await picker.getByRole("option", { name }).click();
    };
    const links = page
        .getByRole("navigation", { name: "Captured events" })
        .getByRole("link");
    await expect(links).toHaveCount(2);
    expect(
        (await page.request.get("/api/environments?after=invalid")).status(),
    ).toBe(400);
    expect(
        (await page.request.get("/api/events?environment_id=invalid")).status(),
    ).toBe(400);
    expect(
        (
            await page.request.post("/api/environments", {
                headers: { origin: "https://different.example" },
                data: {},
            })
        ).status(),
    ).toBe(403);
    expect(
        (
            await page.request.post("/api/environments", {
                headers: { origin: operatorOrigin },
                data: {
                    organization_name: "Acme",
                    project_name: " ",
                    name: "Staging",
                },
            })
        ).status(),
    ).toBe(400);
    const anchor = (await filter.boundingBox())!;
    await filter.click();
    await expect(picker).toBeVisible();
    const menu = (await picker.boundingBox())!;
    expect(menu.x).toBeCloseTo(anchor.x);
    expect(menu.y).toBeCloseTo(anchor.y + anchor.height + 6);
    await expect(picker.getByText("Default application")).toBeVisible();
    const all = picker.getByRole("option", { name: "All environments" });
    await expect(all).toBeFocused();
    await all.press("ArrowDown");
    const archive = picker.getByRole("option", { name: "Archive" });
    await expect(archive).toBeFocused();
    await archive.press("Escape");
    await expect(picker).toBeHidden();
    await expect(filter).toBeFocused();
    await filter.press("Enter");
    await all.press("ArrowDown");
    await archive.press("Enter");
    await expect(filter).toContainText("Archive");
    await expect(filter).toContainText("Default application");
    const empty = page.getByText("No requests captured in this environment.", {
        exact: true,
    });
    await expect(empty).toBeVisible();
    await expect(
        page.getByRole("button", { name: "View webhook URL" }),
    ).toBeVisible();
    await choose("All environments");
    await expect(links).toHaveCount(2);

    const staging = "Acme / Payments / Staging";
    await page
        .getByRole("button", { name: "Projects & environments", exact: true })
        .click();
    const projects = page.getByRole("dialog", {
        name: "Projects & environments",
        exact: true,
    });
    await projects.getByRole("button", { name: "New project" }).click();
    await projects.getByLabel("Company").fill("Acme");
    await projects.getByLabel("Project name").fill("Payments");
    await projects.getByLabel("Environment name").fill("Staging");
    await projects.getByRole("button", { name: "Create project" }).click();
    await expect(projects.getByText("Staging", { exact: true })).toBeVisible();
    await projects.getByRole("button", { name: "Close dialog" }).click();

    await page.getByRole("button", { name: "Endpoint settings" }).click();
    const settings = page.getByRole("dialog", { name: "Endpoint settings" });
    await expect(
        settings.getByRole("button", {
            name: /^(New environment|New project)$/,
        }),
    ).toHaveCount(0);
    await settings.getByLabel("Selected endpoint").selectOption({
        label: "Build notifications — Default organization / Default application / Unassigned",
    });
    const webhookUrl = await settings
        .getByLabel("Webhook URL", { exact: true })
        .inputValue();
    await settings
        .getByLabel("Endpoint environment")
        .selectOption({ label: staging });
    await settings.getByRole("button", { name: "Move endpoint" }).click();
    await expect(
        settings.getByRole("status").filter({ hasText: "Endpoint moved" }),
    ).toBeVisible();
    await expect(
        settings.getByLabel("Webhook URL", { exact: true }),
    ).toHaveValue(webhookUrl);
    await settings.getByRole("button", { name: "Close dialog" }).click();

    await choose("Unassigned");
    await expect(empty).toBeVisible();
    await filter.click();
    await expect(
        picker.getByRole("group", { name: "Payments Acme" }),
    ).toBeVisible();
    await picker
        .getByRole("button", { name: "Close environment filter" })
        .click();
    await choose("Staging");
    await expect(links).toHaveCount(2);
    await links.first().click();
    await expect(page).toHaveURL(detailUrl);

    await page.getByRole("button", { name: "Endpoint settings" }).click();
    await settings.getByRole("button", { name: "New endpoint" }).click();
    await expect(
        settings
            .getByLabel("New endpoint environment")
            .locator("option:checked"),
    ).toHaveText(staging);
    await settings.getByLabel("Endpoint name").fill("Staging checkout");
    await settings.getByRole("button", { name: "Create endpoint" }).click();
    await expect(
        settings.getByLabel("Selected endpoint").locator("option:checked"),
    ).toHaveText(`Staging checkout — ${staging}`);
    await expect(
        settings.getByLabel("Endpoint environment").locator("option:checked"),
    ).toHaveText(staging);
    const stagingId = await settings
        .getByLabel("Endpoint environment")
        .inputValue();
    const scoped = await page.request.get(
        `/api/endpoints?environment_id=${stagingId}`,
    );
    expect((await scoped.json()).endpoints).toHaveLength(2);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    const mobileProjects = page.getByRole("button", {
        name: "Projects & environments",
        exact: true,
    });
    await expect(
        mobileProjects.getByText("Projects", { exact: true }),
    ).toBeVisible();
    expect((await mobileProjects.boundingBox())!.height).toBeGreaterThanOrEqual(
        44,
    );
    expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await filter.click();
    await expect(picker).toBeVisible();
    const sheet = (await picker.boundingBox())!;
    expect(sheet.x).toBe(0);
    expect(sheet.width).toBe(375);
    expect(sheet.y + sheet.height).toBe(812);
    await picker.getByRole("option", { name: "Archive" }).click();
    await expect(filter).toContainText("Archive");
    await expect(empty).toBeVisible();
    await page.getByRole("button", { name: "View webhook URL" }).click();
    await expect(
        settings.getByLabel("Selected endpoint").locator("option:checked"),
    ).toHaveText(
        "Build notifications — Default organization / Default application / Archive",
    );
    await settings.getByRole("button", { name: "Close dialog" }).click();

    // The project scope can cross the current environment and still offer endpoints
    // from later pages. Applying it clears the incompatible environment.
    await page.getByText("History filters", { exact: true }).click();
    await page.getByLabel("Project", { exact: true }).selectOption({
        label: "Acme / Payments",
    });
    const endpointOptions = page
        .getByLabel("Endpoint", { exact: true })
        .locator("option");
    await expect(endpointOptions).toHaveCount(3);
    await expect(
        endpointOptions.filter({ hasText: "Staging checkout" }),
    ).toHaveCount(1);
    const applyFilters = page.getByRole("button", { name: "Apply filters" });
    const byProject = page.waitForResponse((response) => {
        const { pathname, searchParams } = new URL(response.url());
        return (
            pathname === "/api/events" &&
            searchParams.has("project_id") &&
            !searchParams.has("environment_id") &&
            !searchParams.has("organization_id")
        );
    });
    await applyFilters.click();
    expect((await byProject).ok()).toBeTruthy();
    await expect(filter).toContainText("All environments");
    await expect(links).toHaveCount(2);
    await filter.click();
    await expect(
        picker.getByRole("option", { name: "Archive", exact: true }),
    ).toHaveCount(0);
    await picker
        .getByRole("button", { name: "Close environment filter" })
        .click();
    await page.getByText("History filters", { exact: true }).click();

    await page.getByLabel("Organization", { exact: true }).selectOption({
        label: "Default organization",
    });
    await expect(page.getByLabel("Project", { exact: true })).toHaveValue("");
    const byOrganization = page.waitForResponse((response) => {
        const { pathname, searchParams } = new URL(response.url());
        return (
            pathname === "/api/events" &&
            searchParams.has("organization_id") &&
            !searchParams.has("project_id") &&
            !searchParams.has("environment_id")
        );
    });
    await applyFilters.click();
    expect((await byOrganization).ok()).toBeTruthy();
    await expect(
        page.getByText("No requests match these filters."),
    ).toBeVisible();
    expect(
        (await page.request.get("/api/events?project_id=bad")).status(),
    ).toBe(400);
    expect(
        (await page.request.get("/api/events?organization_id=bad")).status(),
    ).toBe(400);
});

test("filters UTC history, loads older pages, and preserves depth on refresh", async ({
    page,
}) => {
    const seedHistory = async (count: number) => {
        const response = await page.request.put(
            "http://127.0.0.1:4313/test/events",
            {
                headers: { Authorization: `Bearer ${"7".repeat(64)}` },
                data: { count },
            },
        );
        expect(response.ok()).toBeTruthy();
        return (await response.json()).endpoint_id;
    };
    const endpoint = await seedHistory(53);
    try {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto("/");
        await page
            .getByLabel("Operator password")
            .fill("example-local-passphrase");
        await page.getByRole("button", { name: "Sign in" }).click();

        const links = page
            .getByRole("navigation", { name: "Captured events" })
            .getByRole("link");
        await expect(links).toHaveCount(50);
        const historyToggle = page.getByText("History filters", {
            exact: true,
        });
        await expect(historyToggle).toBeVisible();
        await historyToggle.click();
        await page
            .getByLabel("Endpoint", { exact: true })
            .selectOption(endpoint);
        await page.getByLabel("From date (UTC)").fill("2026-10-04");
        await page.getByLabel("Through date (UTC)").fill("2026-10-04");
        const applyFilters = page.getByRole("button", {
            name: "Apply filters",
        });
        const filtered = page.waitForResponse((response) => {
            const { pathname, searchParams } = new URL(response.url());
            return (
                pathname === "/api/events" &&
                searchParams.get("endpoint_id") === endpoint &&
                searchParams.get("received_from") ===
                    "2026-10-04T00:00:00.000Z" &&
                searchParams.get("received_before") ===
                    "2026-10-05T00:00:00.000Z"
            );
        });
        await applyFilters.click();
        expect((await filtered).ok()).toBeTruthy();
        await expect(links).toHaveCount(50);
        await page.getByRole("button", { name: "Load older events" }).click();
        await expect(links).toHaveCount(53);
        expect(
            new Set(
                await links.evaluateAll((nodes) =>
                    nodes.map((node) => node.getAttribute("href")),
                ),
            ).size,
        ).toBe(53);

        await seedHistory(54);
        await page.getByRole("button", { name: "Refresh events" }).click();
        await expect(links).toHaveCount(54);
        await expect(
            page.getByRole("button", { name: "Load older events" }),
        ).toHaveCount(0);
        expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(375);

        await page.getByLabel("From date (UTC)").fill("2026-10-05");
        await applyFilters.click();
        await expect(
            page
                .getByRole("complementary", { name: "Event log" })
                .getByRole("alert"),
        ).toHaveText(
            "The start date must be before or the same as the end date.",
        );
        await expect(links).toHaveCount(54);
        await page.getByLabel("Through date (UTC)").fill("2026-10-05");
        await applyFilters.click();
        await expect(
            page.getByText("No requests match these filters."),
        ).toBeVisible();
        await expect(links).toHaveCount(0);
        await expect(
            page.getByRole("button", { name: "Load older events" }),
        ).toHaveCount(0);
    } finally {
        await seedHistory(0);
    }
});

test("demo replay is simulated, session-scoped, and keyboard and mobile layouts are usable", async ({
    page,
    browser,
}) => {
    const mobileContext = await browser.newContext({
        viewport: { width: 375, height: 812 },
    });
    const mobile = await mobileContext.newPage();
    await page.goto(demoUrl);
    await expect(page.getByText("Demo mode", { exact: true })).toBeVisible();
    await expect(
        page.getByRole("button", { name: /^Filter by environment/ }),
    ).toHaveCount(0);
    await page.getByRole("tab", { name: "Delivery" }).click();
    await expect(
        page.getByRole("tabpanel").getByText("HTTP 503"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Replay", exact: true }).click();
    await page.getByRole("button", { name: "Queue replay" }).click();
    await expect(
        page.getByRole("tabpanel").getByText("HTTP 204"),
    ).toBeVisible();
    await expect(
        page.getByRole("tabpanel").getByText("HTTP 503"),
    ).toBeVisible();
    expect((await page.request.get(`${demoUrl}/api/endpoints`)).status()).toBe(
        403,
    );
    expect(
        (await page.request.get(`${demoUrl}/api/environments`)).status(),
    ).toBe(403);
    expect(
        (
            await page.request.post(`${demoUrl}/webhooks/no-public-ingest`)
        ).status(),
    ).toBe(404);

    await mobile.goto(demoUrl);
    await expect(
        mobile.getByRole("heading", { name: "Event log" }),
    ).toBeVisible();
    const links = mobile
        .getByRole("navigation", { name: "Captured events" })
        .getByRole("link");
    await links.first().focus();
    await mobile.keyboard.press("ArrowDown");
    await expect(links.nth(1)).toBeFocused();
    await mobile.keyboard.press("Home");
    await mobile.keyboard.press("Enter");
    await expect(mobile).toHaveURL(/\/events\//);
    await expect(
        mobile.getByRole("heading", { name: "Event log" }),
    ).toBeHidden();
    await mobile.getByRole("tab", { name: "Delivery" }).click();
    await expect(
        mobile.getByRole("tabpanel").getByText("HTTP 503"),
    ).toBeVisible();
    await expect(
        mobile.getByRole("tabpanel").getByText("HTTP 204"),
    ).toHaveCount(0);
    const overflow = await mobile.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
    await mobile.getByRole("button", { name: "Events", exact: true }).click();
    await expect(
        mobile.getByRole("heading", { name: "Event log" }),
    ).toBeVisible();
    await mobileContext.close();
});

test("hides a previously open event after scoped access is lost", async ({
    page,
}) => {
    let access: "allowed" | "transient" | "denied" = "allowed";
    const historyPath = "/api/events";
    const attemptsPath = `/api${detailUrl}/attempts`;
    await page.route(
        (url) => url.pathname === historyPath || url.pathname === attemptsPath,
        (route) => {
            if (access === "allowed") return route.continue();
            if (access === "transient")
                return route.fulfill({
                    status: 503,
                    json: { message: "Temporarily unavailable." },
                });
            if (new URL(route.request().url()).pathname === historyPath)
                return route.fulfill({
                    status: 403,
                    json: { message: "Membership is unavailable." },
                });
            return route.fulfill({
                status: 404,
                json: { message: "This event could not be found." },
            });
        },
    );

    await page.goto(detailUrl);
    await page.getByLabel("Operator password").fill("example-local-passphrase");
    await page.getByRole("button", { name: "Sign in" }).click();
    const payload = page.getByRole("region", {
        name: "Formatted JSON request body",
    });
    const links = page
        .getByRole("navigation", { name: "Captured events" })
        .getByRole("link");
    await expect(payload).toBeVisible();
    await expect(links).toHaveCount(2);

    access = "transient";
    const unavailable = page.waitForResponse(
        (response) =>
            new URL(response.url()).pathname === historyPath &&
            response.status() === 503,
    );
    await page.getByRole("button", { name: "Refresh events" }).click();
    await unavailable;
    await expect(payload).toBeVisible();
    await expect(links).toHaveCount(2);

    access = "denied";
    await page.getByRole("button", { name: "Refresh events" }).click();
    const detailAlert = page
        .getByRole("main", { name: "Event detail" })
        .getByRole("alert");
    await expect(
        detailAlert.getByText("This event could not be found.", {
            exact: true,
        }),
    ).toBeVisible();
    await expect(payload).toHaveCount(0);
    await expect(links).toHaveCount(0);
    await expect(page).toHaveURL(detailUrl);

    access = "transient";
    await expect(
        detailAlert.getByText("Temporarily unavailable.", { exact: true }),
    ).toBeVisible();
    await expect(payload).toHaveCount(0);
});

test("shows a loading state, an error, and recovery", async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const events = `${demoUrl}/api/events`;
    await page.route(
        events,
        async (route) => {
            await gate;
            await route.fulfill({
                status: 503,
                json: { message: "Fixture temporarily unavailable." },
            });
        },
        { times: 1 },
    );
    await page.goto(demoUrl);
    await expect(
        page.getByRole("status", { name: "Loading events" }),
    ).toBeVisible();
    release();
    await expect(
        page
            .getByRole("complementary", { name: "Event log" })
            .getByRole("alert"),
    ).toHaveText(/Fixture temporarily unavailable/);
    await page.getByRole("button", { name: "Refresh events" }).click();
    await expect(
        page
            .getByRole("navigation", { name: "Captured events" })
            .getByRole("link"),
    ).toHaveCount(3);
});
