import { spawnSync } from "node:child_process";

function fail(message) {
    console.error(message);
    process.exit(1);
}

const [rawIssuer, incumbent, replacement, ...extras] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
if (
    extras.length || !rawIssuer || !uuid.test(incumbent ?? "") ||
    !uuid.test(replacement ?? "") || incumbent.toLowerCase() === replacement.toLowerCase()
) {
    fail("Usage: node tools/owner_recover.mjs <Supabase Auth issuer> <incumbent UUID> <replacement UUID>");
}
const issuer = URL.parse(rawIssuer);
if (
    !issuer || issuer.protocol !== "https:" || issuer.pathname !== "/auth/v1" ||
    issuer.username || issuer.password || issuer.search || issuer.hash
) {
    fail("Supply the HTTPS Supabase Auth issuer ending in /auth/v1.");
}
if (!process.env.PGDATABASE && !process.env.PGSERVICE) {
    fail("Select the intended PostgreSQL database explicitly with PGDATABASE or PGSERVICE.");
}

const result = spawnSync(
    "psql",
    ["-XqAtw", "-v", "ON_ERROR_STOP=1", "-v", `issuer=${issuer.href}`,
        "-v", `incumbent=${incumbent}`, "-v", `replacement=${replacement}`],
    {
        input: "SELECT webhook_recover_installation_owner(:'issuer', :'incumbent'::uuid, :'replacement'::uuid);",
        encoding: "utf8",
    },
);
if (result.error?.code === "ENOENT") fail("PostgreSQL psql is required.");
if (result.status !== 0) {
    fail("PostgreSQL recovery failed. Check the connection, migrations, and migration-role privileges.");
}
switch (result.stdout.trim()) {
    case "recovered":
        console.log("Installation owner replaced. The outgoing account's inspector sessions were revoked.");
        break;
    case "missing_owner":
        fail("No incumbent installation owner matches that issuer and UUID.");
        break;
    case "replacement_already_owner":
        fail("The replacement account already owns this installation.");
        break;
    case "replacement_not_verified":
        fail("The replacement account must first sign in to this installation with its verified GitHub primary email.");
        break;
    default:
        fail("Check both account UUIDs and the Supabase issuer.");
}
