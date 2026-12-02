import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rmdir, unlink } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? "missing:");
assert.match(dbUrl.protocol, /^postgres(?:ql)?:$/, "Set TEST_DATABASE_URL to a PostgreSQL test database");
const backend = fileURLToPath(new URL("../backend/", import.meta.url));
const binary = resolve(backend, "target", "debug", process.platform === "win32" ? "webhook-inspector.exe" : "webhook-inspector");
const schema = "release_" + randomBytes(8).toString("hex");
const token = randomBytes(32).toString("hex");
const postgres = {
  ...process.env,
  PGHOST: dbUrl.hostname.replace(/^\[|\]$/g, ""),
  PGPORT: dbUrl.port || "5432",
  PGDATABASE: decodeURIComponent(dbUrl.pathname.slice(1)),
  PGUSER: decodeURIComponent(dbUrl.username),
  PGPASSWORD: decodeURIComponent(dbUrl.password),
  PGSSLMODE: dbUrl.searchParams.get("sslmode") ?? "prefer",
  PGCONNECT_TIMEOUT: "5",
};

function sql(query, scoped = true) {
  const result = spawnSync("psql", ["-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1"], {
    env: { ...postgres, PGOPTIONS: scoped ? "-csearch_path=" + schema : "" },
    input: query,
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.status, 0, "PostgreSQL test query failed: " + (result.stderr ?? result.error?.message ?? ""));
  return result.stdout.trim();
}

const scopedUrl = new URL(dbUrl);
scopedUrl.searchParams.set("options", "-csearch_path=" + schema);
const operator = { Authorization: "Bearer " + token };
const observed = [];
const sockets = new Set();
const downstream = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  observed.push({ url: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks), res });
  if (req.url === "/drop") req.socket.destroy();
  else if (req.url === "/hold" || req.url === "/timeout") return;
  else if (req.url === "/failure") res.writeHead(503).end();
  else if (req.url === "/redirect") res.writeHead(307, { Location: "/redirect-target" }).end();
  else res.writeHead(204).end();
});
downstream.on("connection", (socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
});
downstream.listen(0, "127.0.0.1");
await once(downstream, "listening");
const downstreamPort = downstream.address().port;
const downstreamUrl = "http://127.0.0.1:" + downstreamPort;
const appEnv = {
  ...process.env,
  DATABASE_URL: scopedUrl.toString(),
  OPERATOR_API_TOKEN: token,
  // The fixture exercises the operator API without a Supabase session.
  SUPABASE_URL: "",
  SUPABASE_PUBLISHABLE_KEY: "",
  APP_MODE: "operator",
  WEBHOOK_BIND_ADDR: "127.0.0.1:0",
  WEBHOOK_PRIVATE_DESTINATIONS: "127.0.0.1:" + downstreamPort,
  MAX_CAPTURE_BODY_BYTES: "2097152",
};

async function until(check, description, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(80);
  }
  throw new Error("Timed out waiting for " + description);
}

let service;
let peer;

async function launch(env = appEnv) {
  const child = spawn(binary, [], { cwd: backend, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let error;
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", (failure) => { error = failure; });
  const service = { child };
  try {
    service.url = await until(() => {
      if (error) throw error;
      if (child.exitCode !== null) throw new Error("Backend startup failed: " + stderr.trim());
      return stdout.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    }, "test backend startup");
    return service;
  } catch (failure) {
    await stop(service);
    throw failure;
  }
}

async function stop(service) {
  if (!service || service.child.exitCode !== null || service.child.signalCode !== null || !service.child.pid) return;
  const closed = once(service.child, "exit");
  service.child.kill();
  const timer = setTimeout(() => service.child.kill("SIGKILL"), 12_000);
  try {
    await closed;
  } finally {
    clearTimeout(timer);
  }
}

async function api(path, { method = "GET", data, authorize = true, status = 200 } = {}) {
  const headers = { ...(authorize ? operator : {}), ...(data === undefined ? {} : { "Content-Type": "application/json" }) };
  const result = await fetch(service.url + path, {
    method, headers, body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(result.status, status, method + " " + path);
  if (authorize && path.startsWith("/api/")) assert.equal(result.headers.get("cache-control"), "no-store");
  return result;
}

function ingress(path, body, headers = [], method = "POST") {
  return new Promise((resolve, reject) => {
    const url = new URL(service.url);
    const req = request({
      hostname: url.hostname, port: url.port, path, method,
      headers: ["Host", url.host, "Content-Length", String(body.length), ...headers],
    }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode));
    });
    req.once("error", reject);
    req.setTimeout(8_000, () => req.destroy(new Error("Test capture timed out")));
    req.end(body);
  });
}

function migrate(cwd) {
  const migration = spawnSync(binary, ["migrate"], { cwd, env: appEnv, encoding: "utf8", timeout: 20_000 });
  assert.equal(migration.status, 0, "SQLx migration failed: " + (migration.stderr ?? migration.error?.message ?? ""));
}

async function migrateLegacy() {
  const directory = await mkdtemp(resolve(tmpdir(), "webhook-legacy-"));
  const migrations = resolve(directory, "migrations");
  const files = [
    "0001_create_webhook_capture_tables.sql",
    "0002_index_recent_webhook_events.sql",
    "0003_create_webhook_delivery_tables.sql",
  ];
  const copied = [];
  await mkdir(migrations);
  try {
    for (const file of files) {
      const target = resolve(migrations, file);
      await copyFile(resolve(backend, "migrations", file), target);
      copied.push(target);
    }
    migrate(directory);
  } finally {
    for (const file of copied) await unlink(file);
    await rmdir(migrations);
    await rmdir(directory);
  }
}

async function verifyOrganization(legacyEndpoint, legacyEvent, legacyAttempt) {
  await api("/api/environments", { authorize: false, status: 401 });
  const initial = await (await api("/api/environments")).json();
  assert.equal(initial.next_after, null);
  const [unassigned] = initial.environments;
  assert.equal(unassigned.name, "Unassigned");
  const readEndpoints = async (id) => (await (await api(`/api/endpoints?environment_id=${id}`)).json()).endpoints;
  const readEvents = async (id) => (await (await api(`/api/events?environment_id=${id}`)).json()).events;
  const [legacy] = await readEndpoints(unassigned.id);
  assert.equal(legacy.id, legacyEndpoint);
  assert.equal(legacy.ingest_key, "legacy-organization-fixture");
  assert.equal(legacy.environment_id, unassigned.id);
  assert.equal((await readEvents(unassigned.id))[0].id, legacyEvent);

  const createEnvironment = async (organization_name, project_name, name) =>
    (await api("/api/environments", { method: "POST", data: { organization_name, project_name, name } })).json();
  const created = await Promise.all(Array.from({ length: 6 }, () => createEnvironment(" Fixture company ", " Store ", " Production ")));
  const [production] = created;
  assert(created.every(({ id }) => id === production.id));
  assert.equal(production.organization_name, "Fixture company");
  assert.equal(production.project_name, "Store");
  assert.equal(production.name, "Production");
  const other = await createEnvironment("Another fixture company", "Store", "Production");
  assert.notEqual(other.id, production.id);
  assert.notEqual(other.project_id, production.project_id);
  const issuer = "https://fixture.supabase.co/auth/v1";
  const admin = randomUUID();
  const developer = randomUUID();
  const outsider = randomUUID();
  sql(`INSERT INTO webhook_organization_memberships VALUES
    ('${issuer}', '${admin}', '${production.organization_id}', 'administrator'),
    ('${issuer}', '${developer}', '${production.organization_id}', 'developer');
    INSERT INTO webhook_environment_grants VALUES
    ('${issuer}', '${developer}', '${production.organization_id}', '${production.id}');`);
  function allowed(subject, aal, environment, write, actorIssuer = issuer) {
    const actor = JSON.stringify({ issuer: actorIssuer, subject, aal });
    return sql(`SELECT webhook_can_access_environment('${actor}', '${environment}', ${write})`) === "t";
  }
  assert.equal(allowed(admin, "aal1", production.id, false), false);
  assert.equal(allowed(admin, "aal2", production.id, true), true);
  assert.equal(allowed(admin, "aal2", other.id, false), false);
  assert.equal(allowed(admin, "aal2", production.id, true, "https://other.supabase.co/auth/v1"), false);
  assert.equal(allowed(outsider, "aal2", production.id, false), false);
  assert.equal(allowed(developer, "aal1", production.id, false), true);
  assert.equal(allowed(developer, "aal2", production.id, true), false);
  assert.equal(allowed(developer, "aal1", other.id, false), false);
  const scopedOnLegacy = await fetch(service.url + "/api/events", {
    headers: { ...operator, "X-Inspector-Session": "fixture-session" },
  });
  assert.equal(scopedOnLegacy.status, 503);
  await api("/api/environments", { method: "POST", data: { organization_name: " ", project_name: "Store", name: "Test" }, status: 400 });
  const assignment = `/api/endpoints/${legacy.id}/environment`;
  const move = (environment_id, status, authorize = true) => api(assignment, { method: "PUT", data: { environment_id }, status, authorize });
  await move(production.id, 401, false);
  await move(randomUUID(), 404);
  await move(production.id, 204);
  assert.deepEqual(await readEndpoints(unassigned.id), []);
  const [assigned] = await readEndpoints(production.id);
  assert.deepEqual(assigned, { ...legacy, environment_id: production.id });
  assert.deepEqual(await readEvents(unassigned.id), []);
  assert.deepEqual(await readEvents(other.id), []);
  assert.equal((await readEvents(production.id))[0].id, legacyEvent);
  assert.deepEqual(Buffer.from(await (await api(`/api/events/${legacyEvent}/body`)).arrayBuffer()), Buffer.from([0, 255, 128]));
  const { attempts } = await (await api(`/api/events/${legacyEvent}/attempts`)).json();
  assert.equal(attempts[0].id, legacyAttempt);
  assert.equal(attempts[0].response_status, 204);
  assert.equal(await ingress(`/webhooks/${legacy.ingest_key}`, Buffer.from("still valid")), 202);
  assert.equal((await readEvents(production.id)).length, 2);
  const newEndpoint = await (await api("/api/endpoints", { method: "POST", data: { name: "New fixture", environment_id: other.id }, status: 201 })).json();
  assert.equal(newEndpoint.environment_id, other.id);
  await api("/api/endpoints", { method: "POST", data: { name: "Missing scope", environment_id: randomUUID() }, status: 404 });
  await api("/api/events?environment_id=invalid", { status: 400 });
  sql(`INSERT INTO webhook_environments (project_id, name) SELECT '${other.project_id}', 'Page fixture ' || i FROM generate_series(1, 100) AS i`);
  const first = await (await api("/api/environments")).json();
  assert.equal(first.environments.length, 100);
  assert.equal(first.next_after, first.environments.at(-1).id);
  const second = await (await api(`/api/environments?after=${first.next_after}`)).json();
  assert.equal(second.environments.length, 3);
  assert.equal(second.next_after, null);
  assert(second.environments.every(({ id }) => !first.environments.some((row) => row.id === id)));
}

async function main() {
  let schemaCreated = false;
  try {
    sql("CREATE SCHEMA " + schema, false);
    schemaCreated = true;
    await migrateLegacy();
    const legacyEndpoint = sql("INSERT INTO webhook_endpoints (name, ingest_key) VALUES ('Legacy fixture', 'legacy-organization-fixture') RETURNING id");
    const legacyEvent = sql(`INSERT INTO webhook_events (endpoint_id, method, request_target, headers, body) VALUES ('${legacyEndpoint}', 'POST', '/webhooks/legacy-organization-fixture', '[]', decode('00ff80', 'hex')) RETURNING id`);
    const legacyAttempt = sql(`INSERT INTO webhook_delivery_attempts (event_id, trigger, destination_url, state, started_at, finished_at, response_status) VALUES ('${legacyEvent}', 'forward', 'https://legacy-fixture.example.test/webhooks', 'succeeded', now(), now(), 204) RETURNING id`);
    migrate(backend);
    service = await launch();
    await api("/health", { authorize: false });
    await verifyOrganization(legacyEndpoint, legacyEvent, legacyAttempt);
    await api("/api/events", { authorize: false, status: 401 });
    await api("/api/endpoints", { authorize: false, method: "POST", data: { name: "Unauthorized" }, status: 401 });
    const endpoint = await (await api("/api/endpoints", { method: "POST", data: { name: "Release fixture" }, status: 201 })).json();
    assert.match(endpoint.id, /^[0-9a-f-]{36}$/);
    assert.match(endpoint.ingest_key, /^[A-Za-z0-9_-]{32,}$/);
    const configured = await (await api("/api/endpoints")).json();
    assert(configured.endpoints.some(({ id }) => id === endpoint.id));
    const capturePath = "/webhooks/" + endpoint.ingest_key;
    const destinationPath = "/api/endpoints/" + endpoint.id + "/destination";
    const setDestination = (path, enabled = true) => api(destinationPath, { method: "PUT", data: { url: downstreamUrl + path, enabled } });
    const attempts = async (id) => (await (await api("/api/events/" + id + "/attempts")).json()).attempts;
    const latest = async (id, state) => until(async () => (await attempts(id)).find((attempt) => attempt.state === state), "delivery state " + state);
    const replay = async (id, key, status = 202) => api("/api/events/" + id + "/replay", { method: "POST", data: { replay_key: key }, status });
    const eventId = (marker) => sql("SELECT id FROM webhook_events WHERE request_target LIKE '%?case=" + marker + "' AND endpoint_id='" + endpoint.id + "'");
    const capture = async (marker, body, headers = [], method = "POST") => {
      assert.equal(await ingress(capturePath + "?case=" + marker, body, headers, method), 202, marker);
      const id = eventId(marker);
      assert.match(id, /^[0-9a-f-]{36}$/);
      return id;
    };
    assert.equal(await ingress("/webhooks/unknown", Buffer.alloc(0)), 404);
    const oversized = await fetch(service.url + capturePath, {
      method: "POST", body: new Uint8Array(2 * 1024 * 1024 + 1), signal: AbortSignal.timeout(5_000),
    });
    assert.equal(oversized.status, 413);
    const opaque = Buffer.from([0, 255, 13, 10, 128]);
    const stored = await capture("binary", opaque, [
      "X-Example", "first", "X-Example", "second",
      "X-Raw", String.fromCharCode(255), "Authorization", "fixture-value",
    ]);
    const rawHeaders = sql("SELECT headers FROM webhook_events WHERE id='" + stored + "'");
    assert.deepEqual(JSON.parse(rawHeaders).filter(({ name }) => name === "x-example").map(({ value }) => value), ["Zmlyc3Q=", "c2Vjb25k"]);
    assert.equal(sql("SELECT encode(body, 'hex') FROM webhook_events WHERE id='" + stored + "'"), opaque.toString("hex"));
    const details = await (await api("/api/events/" + stored)).json();
    assert(!JSON.stringify(details).includes(endpoint.ingest_key));
    assert(details.headers.filter(({ name, value }) => name === "x-example" && ["first", "second"].includes(value)).length === 2);
    assert(details.headers.some(({ name, value, encoding }) => name === "x-raw" && value === "/w==" && encoding === "base64"));
    assert(details.headers.some(({ name, redacted }) => name === "authorization" && redacted));
    assert(!JSON.stringify(details).includes("fixture-value"));
    const original = await api("/api/events/" + stored + "/body");
    assert.match(original.headers.get("content-disposition"), /^attachment/);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), opaque);
    await api("/api/events/" + stored + "/body", { authorize: false, status: 401 });
    await api("/api/events/" + stored + "/replay", { authorize: false, method: "POST", data: { replay_key: randomUUID() }, status: 401 });
    await api(destinationPath, { authorize: false, method: "PUT", data: { url: downstreamUrl + "/ok", enabled: true }, status: 401 });
    for (const [marker, body, kind] of [["empty", "", "empty"], ["text", "hello", "text"], ["json", '{"total":12}', "text"]]) {
      const id = await capture(marker, Buffer.from(body));
      const payload = await (await api("/api/events/" + id + "/payload")).json();
      assert.equal(payload.kind, kind);
      if (kind === "text") assert.equal(payload.text, body);
    }
    assert((await (await api("/api/events")).json()).events.some(({ id }) => id === stored));
    sql(`INSERT INTO webhook_delivery_attempts (
           event_id, trigger, destination_url, state, queued_at, started_at, finished_at,
           response_status, replay_key
         )
         SELECT '${stored}', 'replay', '${downstreamUrl}/ok', 'succeeded', now() - (n / 3) * interval '1 second',
                now(), now(), 204, gen_random_uuid()
         FROM generate_series(1, 101) AS history(n);`);
    const historyUrl = "/api/events/" + stored + "/attempts";
    const firstPage = await (await api(historyUrl)).json();
    assert.equal(firstPage.attempts.length, 100);
    assert.equal(firstPage.next_before, firstPage.attempts.at(-1).id);
    const older = await (await api(historyUrl + "?before=" + firstPage.next_before)).json();
    assert.equal(older.attempts.length, 1);
    assert.equal(older.next_before, null);
    assert(!firstPage.attempts.some(({ id }) => id === older.attempts[0].id));
    await api(historyUrl + "?before=" + randomUUID(), { status: 400 });

    for (const url of ["file:///tmp/webhook", "http://169.254.169.254/", "http://localhost:" + downstreamPort, "http://user:synthetic@127.0.0.1:" + downstreamPort]) {
      await api(destinationPath, { method: "PUT", data: { url, enabled: true }, status: 400 });
    }
    await setDestination("/failure");
    const failedId = await capture("failed", Buffer.from("try again"));
    assert.equal((await latest(failedId, "failed")).response_status, 503);
    await setDestination("/deliver?source=configured&mode=test");
    const compressed = gzipSync(Buffer.from('{"total":12}'));
    const compressedId = await capture("gzip", compressed, [
      "Content-Type", "application/json", "Content-Encoding", "gzip",
      "Connection", "close, X-Filtered", "X-Filtered", "skip",
      "Authorization", "fixture-value", "Cookie", "local=yes", "X-API-Key", "fixture-value",
      "X-Example", "first", "X-Example", "second",
    ], "PUT");
    assert.equal((await latest(compressedId, "succeeded")).response_status, 204);
    const delivered = observed.find(({ url, method }) => url === "/deliver?source=configured&mode=test" && method === "PUT");
    assert(delivered);
    assert.deepEqual(delivered.body, compressed);
    assert.equal(delivered.headers["content-type"], "application/json");
    assert.equal(delivered.headers["content-encoding"], "gzip");
    assert.equal(delivered.headers["x-example"], "first, second");
    for (const h of ["x-filtered", "authorization", "cookie", "x-api-key"]) assert.equal(delivered.headers[h], undefined);
    const compressedPreview = await (await api("/api/events/" + compressedId + "/payload")).json();
    assert.equal(compressedPreview.kind, "binary");
    assert.deepEqual(Buffer.from(await (await api("/api/events/" + compressedId + "/body")).arrayBuffer()), compressed);

    const replayKey = randomUUID();
    const submissions = await Promise.all(Array.from({ length: 12 }, () => replay(failedId, replayKey).then((result) => result.json())));
    assert.equal(new Set(submissions.map(({ id }) => id)).size, 1);
    assert.equal((await latest(failedId, "succeeded")).id, submissions[0].id);
    await setDestination("/failure", false);
    assert.equal((await (await replay(failedId, replayKey)).json()).id, submissions[0].id);
    await replay(failedId, randomUUID(), 409);
    assert.equal((await attempts(failedId)).length, 2);
    await setDestination("/redirect");
    const redirect = await capture("redirect", Buffer.alloc(0));
    assert.equal((await latest(redirect, "failed")).response_status, 307);
    assert(!observed.some(({ url }) => url === "/redirect-target"));

    await setDestination("/drop");
    await latest(await capture("drop", Buffer.from("ambiguous")), "unknown");
    await setDestination("/timeout");
    await latest(await capture("timeout", Buffer.from("ambiguous")), "unknown");
    assert.equal(observed.filter(({ url }) => url === "/timeout").length, 1);

    peer = await launch();
    await setDestination("/concurrent");
    const concurrent = await Promise.all(Array.from({ length: 8 }, (_, i) => capture("concurrent-" + i, Buffer.from("fixture-" + i))));
    await Promise.all(concurrent.map((id) => latest(id, "succeeded")));
    assert.equal(observed.filter(({ url }) => url === "/concurrent").length, concurrent.length);
    assert.equal(new Set(observed.filter(({ url }) => url === "/concurrent").map(({ body }) => body.toString())).size, concurrent.length);
    await stop(peer);
    peer = undefined;

    sql(`CREATE FUNCTION deny_attempt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test rollback'; END $$;
         CREATE TRIGGER deny_attempt BEFORE INSERT ON webhook_delivery_attempts FOR EACH ROW EXECUTE FUNCTION deny_attempt();`);
    assert.equal(await ingress(capturePath + "?case=rollback", Buffer.from("atomic")), 500);
    assert.equal(eventId("rollback"), "");
    sql("DROP TRIGGER deny_attempt ON webhook_delivery_attempts; DROP FUNCTION deny_attempt();");

    await setDestination("/hold");
    const stale = await capture("stale", Buffer.from("ownership"));
    await latest(stale, "sending");
    const held = await until(() => observed.find(({ url }) => url === "/hold"), "held outbound response");
    sql("UPDATE webhook_delivery_attempts SET lease_owner = gen_random_uuid() WHERE event_id='" + stale + "'");
    held.res.writeHead(204).end();
    await setDestination("/ok");
    await latest(await capture("after-stale", Buffer.alloc(0)), "succeeded");
    assert.equal((await attempts(stale))[0].state, "sending");

    await stop(service);
    service = undefined;
    sql("UPDATE webhook_delivery_attempts SET lease_expires_at = now() - interval '1 second' WHERE event_id='" + stale + "'");
    const queued = sql(`WITH event AS (
      INSERT INTO webhook_events (endpoint_id, method, request_target, headers, body)
      VALUES ('${endpoint.id}', 'POST', '/synthetic-restart', '[]', decode('', 'hex')) RETURNING id
    ) INSERT INTO webhook_delivery_attempts (event_id, trigger, destination_url, state)
      SELECT id, 'forward', '${downstreamUrl}/ok', 'queued' FROM event RETURNING event_id;`);
    service = await launch();
    await latest(stale, "unknown");
    await latest(queued, "succeeded");
    await stop(service);
    service = await launch({ ...appEnv, APP_MODE: "demo", DATABASE_URL: "", OPERATOR_API_TOKEN: "" });
    await api("/api/events", { status: 404, authorize: false });
    assert.equal(await ingress(capturePath, Buffer.alloc(0)), 404);
    console.log("Passed live PostgreSQL and HTTP capture, exact downloads, delivery, replay, recovery, authentication, destination policy, and demo backend isolation.");
  } finally {
    await stop(peer);
    await stop(service);
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => downstream.close(resolve));
    if (schemaCreated) sql("DROP SCHEMA " + schema + " CASCADE", false);
  }
}

await main();
