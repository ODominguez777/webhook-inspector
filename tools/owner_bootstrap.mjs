import { spawnSync } from "node:child_process";

function fail(message) {
    console.error(message);
    process.exit(1);
}

const [rawIssuer, email, ...extras] = process.argv.slice(2);
if (
    extras.length || !rawIssuer || !email ||
    Buffer.byteLength(email) > 254 || !/^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+$/u.test(email)
) {
    fail("Usage: node tools/owner_bootstrap.mjs <Supabase Auth issuer ending in /auth/v1> <verified GitHub email>");
}
const issuer = URL.parse(rawIssuer);
if (
    !issuer || issuer.protocol !== "https:" || issuer.pathname !== "/auth/v1" ||
    issuer.username || issuer.password || issuer.search || issuer.hash
) {
    fail("Supply the HTTPS Supabase Auth issuer ending in /auth/v1.");
}

const origin = URL.parse(process.env.APP_ORIGIN ?? "");
const loopback = origin && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
if (
    !origin || !(origin.protocol === "https:" || (loopback && origin.protocol === "http:")) ||
    origin.pathname !== "/" || origin.username || origin.password || origin.search || origin.hash
) {
    fail("Set APP_ORIGIN to the inspector's HTTPS origin or a local loopback origin.");
}
if (!process.env.PGDATABASE && !process.env.PGSERVICE) {
    fail("Select the intended PostgreSQL database explicitly with PGDATABASE or PGSERVICE.");
}

const result = spawnSync(
    "psql",
    ["-XqAtw", "-v", "ON_ERROR_STOP=1", "-v", `issuer=${issuer.href}`, "-v", `recipient=${email}`],
    {
        input: "SELECT status, invitation_token FROM webhook_issue_owner_bootstrap(:'issuer', :'recipient');",
        encoding: "utf8",
    },
);
if (result.error?.code === "ENOENT") fail("PostgreSQL psql is required.");
if (result.status !== 0) {
    fail("PostgreSQL issuance failed. Check the connection, migrations, and migration-role privileges.");
}
const [status, token] = result.stdout.trim().split("|");
if (status === "unavailable") fail("The installation already has an owner.");
if (status !== "created" || !/^[0-9a-f]{64}$/.test(token ?? "")) {
    fail("Check the supplied GitHub address and Supabase issuer.");
}

const link = new URL("/invite", origin);
link.hash = new URLSearchParams({ token }).toString();
console.log(link.href);
