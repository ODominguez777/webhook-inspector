import { spawnSync } from "node:child_process";

const usage = "Usage: node tools/review_imports.mjs list | targets | approve <endpoint UUID> <environment UUID>";
const [operation, ...ids] = process.argv.slice(2);
const unassigned = "00000000-0000-4000-8000-000000000003";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const queries = {
    list: `
        SELECT json_build_object(
            'endpoint_id', endpoint.id, 'endpoint_name', endpoint.name,
            'capture_count', history.capture_count, 'first_capture_at', history.first_capture_at,
            'last_capture_at', history.last_capture_at
        )
        FROM webhook_endpoints AS endpoint
        CROSS JOIN LATERAL (
            SELECT count(*) AS capture_count, min(received_at) AS first_capture_at,
                   max(received_at) AS last_capture_at
            FROM webhook_events WHERE endpoint_id = endpoint.id
        ) AS history
        WHERE endpoint.review_pending
        ORDER BY endpoint.name, endpoint.id;
    `,
    targets: `
        SELECT json_build_object(
            'environment_id', environment.id, 'environment_name', environment.name,
            'project_name', project.name, 'organization_name', organization.name
        )
        FROM webhook_environments AS environment
        JOIN webhook_projects AS project ON project.id = environment.project_id
        JOIN webhook_organizations AS organization ON organization.id = project.organization_id
        WHERE environment.id <> '${unassigned}'
        ORDER BY organization.name, project.name, environment.name, environment.id;
    `,
    approve: `
        UPDATE webhook_endpoints AS endpoint
        SET environment_id = target.id, review_pending = false
        FROM webhook_environments AS target
        WHERE endpoint.id = :'endpoint_id'::uuid
          AND endpoint.review_pending
          AND target.id = :'environment_id'::uuid
          AND target.id <> '${unassigned}'
        RETURNING json_build_object('endpoint_id', endpoint.id, 'environment_id', endpoint.environment_id);
    `,
};

function fail(message) {
    console.error(message);
    process.exit(1);
}

if (!Object.hasOwn(queries, operation) || ids.length !== (operation === "approve" ? 2 : 0)) {
    fail(usage);
}
if (ids.some((id) => id.length !== 36 || !uuid.test(id))) fail(usage);
if (!process.env.PGDATABASE && !process.env.PGSERVICE) {
    fail("Select the intended PostgreSQL database explicitly with PGDATABASE or PGSERVICE.");
}

const args = ["-XqAtw", "-v", "ON_ERROR_STOP=1"];
if (operation === "approve") {
    args.push("-v", `endpoint_id=${ids[0]}`, "-v", `environment_id=${ids[1]}`);
}

const result = spawnSync("psql", args, {
    input: String.raw`
        SELECT pg_catalog.pg_has_role(current_user, relowner, 'USAGE') AS can_review
        FROM pg_catalog.pg_class WHERE oid = 'webhook_endpoints'::regclass
        \gset
        \if :can_review
        ${queries[operation]}
        \else
        \echo review_role_required
        \endif
    `,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
});
if (result.error?.code === "ENOENT") fail("PostgreSQL psql is required.");
if (result.status !== 0) {
    fail("PostgreSQL review command failed. Check the connection and applied migrations.");
}

const output = result.stdout.trim();
if (output === "review_role_required") {
    fail("Connect as the PostgreSQL migration or administrator role.");
}
if (operation === "approve" && !output) {
    fail("No pending endpoint was approved. Check the endpoint and target environment IDs.");
}
if (output) console.log(output);
