import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(new URL("../frontend/package.json", import.meta.url));
const { chromium, expect } = require("@playwright/test");
const variables = [
  "TEST_OPERATOR_ORIGIN", "TEST_OPERATOR_PASSWORD", "TEST_DEMO_ORIGIN",
  "TEST_FAILING_DESTINATION", "TEST_WORKING_DESTINATION", "TEST_AMBIGUOUS_DESTINATION",
];
for (const name of variables) assert(process.env[name], "Missing " + name);
const {
  TEST_OPERATOR_ORIGIN: operator,
  TEST_OPERATOR_PASSWORD: password,
  TEST_DEMO_ORIGIN: demo,
  TEST_FAILING_DESTINATION: failedDestination,
  TEST_WORKING_DESTINATION: workingDestination,
  TEST_AMBIGUOUS_DESTINATION: ambiguousDestination,
  TEST_SCREENSHOT_DIRECTORY: screenshots,
} = process.env;

const browser = await chromium.launch();
const viewport = { width: 1440, height: 880 };
const body = JSON.stringify({
  id: "evt_demo_001",
  type: "invoice.paid",
  data: {
    invoice: { id: "inv_demo_001", status: "paid", amount: 1200, currency: "USD" },
    customer: { id: "cus_demo_028" },
  },
});

async function setDestination(dialog, url) {
  await dialog.getByLabel("Destination URL").fill(url);
  await dialog.getByLabel("Enable forwarding").check();
  await dialog.getByRole("button", { name: "Save destination" }).click();
  await expect(dialog.getByText("Saved", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
}

async function send(url, value, method = "POST") {
  const response = await fetch(url, {
    method, body: value, signal: AbortSignal.timeout(5_000),
    headers: {
      "Content-Type": "application/json",
      "X-Fixture": "public-sample-data",
      "X-API-Key": "synthetic-redaction-fixture",
    },
  });
  assert.equal(response.status, 202, "Capture was not accepted");
}

async function replay(page) {
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Queue replay" }).click();
}

async function screenshot(page, name) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, name), animations: "disabled", fullPage: true });
}

try {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(operator);
  await page.getByLabel("Operator password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "No events captured" })).toBeVisible();
  await page.getByRole("button", { name: "Endpoint settings" }).click();
  let dialog = page.getByRole("dialog", { name: "Endpoint settings" });
  await dialog.getByRole("button", { name: "New endpoint" }).click();
  await dialog.getByLabel("Endpoint name").fill("Billing integration");
  await dialog.getByRole("button", { name: "Create endpoint" }).click();
  const webhookField = dialog.getByLabel("Webhook URL");
  await expect(webhookField).toHaveValue(/\/webhooks\//);
  const webhook = await webhookField.inputValue();
  await setDestination(dialog, failedDestination);
  await send(webhook, '{"type":"invoice.updated","invoice_id":"inv_demo_001"}', "PATCH");
  await send(webhook, '{"type":"subscription.created","subscription_id":"sub_demo_009"}');
  await send(webhook, body);
  await page.getByRole("button", { name: "Refresh events" }).click();
  const events = page.getByRole("navigation", { name: "Captured events" }).getByRole("link");
  await expect(events).toHaveCount(3);
  await events.first().click();
  await expect(page.getByRole("region", { name: "Formatted JSON request body" })).toContainText("invoice.paid");
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download original" }).click();
  const download = await downloadPromise;
  assert.equal(await readFile(await download.path(), "utf8"), body);
  await page.getByRole("tab", { name: "Headers" }).click();
  await expect(page.getByRole("tabpanel")).toContainText("x-fixture");
  await expect(page.getByRole("tabpanel")).not.toContainText("synthetic-redaction-fixture");
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByRole("tabpanel")).toContainText("HTTP 503", { timeout: 12_000 });

  await page.getByRole("button", { name: "Endpoint settings" }).click();
  dialog = page.getByRole("dialog", { name: "Endpoint settings" });
  await setDestination(dialog, workingDestination);
  await replay(page);
  await expect(page.getByRole("tabpanel")).toContainText("HTTP 204", { timeout: 12_000 });
  await expect(page.getByRole("tabpanel")).toContainText("HTTP 503");
  await page.getByRole("button", { name: "Refresh events" }).click();
  await expect(events.first()).toContainText("Succeeded");
  await screenshot(page, "operator-delivery.png");
  await page.getByRole("tab", { name: "Payload" }).click();
  await expect(page.getByRole("region", { name: "Formatted JSON request body" })).toContainText("invoice.paid");
  await screenshot(page, "operator-payload.png");

  await page.getByRole("button", { name: "Endpoint settings" }).click();
  dialog = page.getByRole("dialog", { name: "Endpoint settings" });
  await setDestination(dialog, ambiguousDestination);
  await send(webhook, '{"type":"invoice.payment_pending"}');
  await page.getByRole("button", { name: "Refresh events" }).click();
  await expect(events).toHaveCount(4);
  await events.first().click();
  await expect(page.getByText("The destination may have processed this request.", { exact: true })).toBeVisible({ timeout: 12_000 });
  await expect(page.getByRole("button", { name: "Replay", exact: true })).toBeEnabled();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await context.close();

  const first = await browser.newContext({ viewport });
  const demoPage = await first.newPage();
  await demoPage.goto(demo);
  await demoPage.getByRole("navigation", { name: "Captured events" }).getByRole("link").first().click();
  await demoPage.getByRole("tab", { name: "Delivery" }).click();
  const firstHistory = demoPage.getByRole("tabpanel");
  await expect(firstHistory.getByRole("heading", { name: "Initial delivery" })).toBeVisible();
  await replay(demoPage);
  await expect(firstHistory.getByRole("heading", { name: "Manual replay" })).toBeVisible();
  await expect(firstHistory).toContainText("Succeeded");
  await expect(firstHistory).toContainText("Failed");
  await demoPage.getByRole("button", { name: "Refresh events" }).click();
  await expect(demoPage.getByRole("navigation", { name: "Captured events" }).getByRole("link").first()).toContainText("Succeeded");
  await screenshot(demoPage, "demo-replay.png");

  const second = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const fresh = await second.newPage();
  await fresh.goto(demo);
  await fresh.getByRole("navigation", { name: "Captured events" }).getByRole("link").first().click();
  await fresh.getByRole("tab", { name: "Delivery" }).click();
  await expect(fresh.getByRole("tabpanel")).toContainText("Failed");
  await expect(fresh.getByRole("tabpanel").getByRole("heading", { name: "Manual replay" })).toHaveCount(0);
  await expect(fresh.getByRole("button", { name: "Endpoint settings" })).toHaveCount(0);
  await second.close();
  await first.close();
  console.log("Passed live browser login, provisioning, exact download, forwarding, replay, ambiguous delivery, and isolated mobile demo replay.");
} finally {
  await browser.close();
}
