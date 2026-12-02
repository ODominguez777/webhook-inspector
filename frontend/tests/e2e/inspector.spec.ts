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
    await expect(settings.getByLabel("Webhook URL")).toHaveValue(
        "http://127.0.0.1:4313/webhooks/synthetic-ci-ingest-key",
    );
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
    await expect(settings.getByLabel("Webhook URL")).toHaveValue(
        /\/webhooks\/synthetic-/,
    );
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
    await expect(settings.getByLabel("Webhook URL")).toHaveCount(0);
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
    await expect(settings.getByLabel("Webhook URL")).toHaveValue(
        /\/webhooks\/synthetic-archive-ingest-key$/,
    );
});

test("organizes existing endpoints and their captured events by environment", async ({
    page,
}) => {
    await page.goto("/");
    await page.getByLabel("Operator password").fill("example-local-passphrase");
    await page.getByRole("button", { name: "Sign in" }).click();

    const filter = page.getByLabel("Filter by environment");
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
    await filter.selectOption({
        label: "Default organization / Default application / Archive",
    });
    const empty = page.getByText("No requests captured in this environment.", {
        exact: true,
    });
    await expect(empty).toBeVisible();
    await filter.selectOption({ label: "All environments" });
    await expect(links).toHaveCount(2);

    await page.getByRole("button", { name: "Endpoint settings" }).click();
    const settings = page.getByRole("dialog", { name: "Endpoint settings" });
    await settings.getByLabel("Selected endpoint").selectOption({
        label: "Build notifications — Default organization / Default application / Unassigned",
    });
    const webhookUrl = await settings.getByLabel("Webhook URL").inputValue();
    await settings.getByRole("button", { name: "New environment" }).click();
    await settings.getByLabel("Company").fill("Acme");
    await settings.getByLabel("App", { exact: true }).fill("Payments");
    await settings.getByLabel("Environment name").fill("Staging");
    await settings.getByRole("button", { name: "Create environment" }).click();

    const staging = "Acme / Payments / Staging";
    await settings
        .getByLabel("Endpoint environment")
        .selectOption({ label: staging });
    await settings.getByRole("button", { name: "Move endpoint" }).click();
    await expect(
        settings.getByRole("status").filter({ hasText: "Endpoint moved" }),
    ).toBeVisible();
    await expect(settings.getByLabel("Webhook URL")).toHaveValue(webhookUrl);
    await settings.getByRole("button", { name: "Close dialog" }).click();

    await filter.selectOption({
        label: "Default organization / Default application / Unassigned",
    });
    await expect(empty).toBeVisible();
    await filter.selectOption({ label: staging });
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
    await expect(page.getByLabel("Filter by environment")).toHaveCount(0);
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
