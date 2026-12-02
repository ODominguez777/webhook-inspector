import { defineConfig, devices } from "@playwright/test";

const operator = "http://127.0.0.1:4311";
const demo = "http://127.0.0.1:4312";
const fixture = "http://127.0.0.1:4313";
const shared = {
    SESSION_SECRET: "browser-test-session-secret-local-only",
    ALLOW_INSECURE_HTTP: "true",
    NEXT_TELEMETRY_DISABLED: "1",
};

export default defineConfig({
    testDir: "./tests/e2e",
    workers: 1,
    forbidOnly: Boolean(process.env.CI),
    retries: 0,
    use: {
        ...devices["Desktop Chrome"],
        baseURL: operator,
        trace: "retain-on-failure",
    },
    webServer: [
        {
            command: "node tests/e2e/backend-fixture.mjs",
            url: `${fixture}/health`,
            env: { FIXTURE_PORT: "4313", FIXTURE_TOKEN: "7".repeat(64) },
        },
        {
            command: "npm run start -- --hostname 127.0.0.1 --port 4311",
            url: `${operator}/api/health`,
            env: {
                ...shared,
                APP_MODE: "operator",
                OPERATOR_AUTH: "password",
                APP_ORIGIN: operator,
                BACKEND_URL: fixture,
                PUBLIC_WEBHOOK_BASE_URL: fixture,
                OPERATOR_API_TOKEN: "7".repeat(64),
                OPERATOR_PASSWORD: "example-local-passphrase",
            },
        },
        {
            command: "npm run start -- --hostname 127.0.0.1 --port 4312",
            url: `${demo}/api/health`,
            env: {
                ...shared,
                APP_MODE: "demo",
                APP_ORIGIN: demo,
                BACKEND_URL: "",
                OPERATOR_API_TOKEN: "",
                OPERATOR_PASSWORD: "",
            },
        },
    ],
});
