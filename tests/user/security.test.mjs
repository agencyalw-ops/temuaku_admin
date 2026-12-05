import assert from "node:assert/strict";
import { test } from "node:test";
import { createInvitationApi } from "../../src/lib/server/user-api/invitations.mjs";
import { alerts, createLogger, operationalMetrics, redactLog } from "../../src/lib/server/user-api/observability.mjs";
import { createPublicationApi } from "../../src/lib/server/user-api/publication.mjs";
import { alice, appOrigin, createDatabase, createTestApi, purchase } from "./setup.mjs";

test("§15 HTTP hardening for the customer API", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const call = createTestApi(db, ({ transact }) => ({
    invitations: createInvitationApi({ transact, publicUrl: slug => "/" + slug }),
    publication: createPublicationApi({ transact, publicUrl: slug => "/" + slug }),
  }));
  const mine = await purchase(db, alice);
  const path = "invitations/" + mine.invitationId;

  await t.test("every response carries a request id and safe headers", async () => {
    const { headers } = await call("GET", path, { status: 200, headers: { Origin: appOrigin } });
    assert.match(headers.get("X-Request-Id"), /^[0-9a-f-]{36}$/);
    assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(headers.get("Cache-Control"), "private, no-store");
    assert.equal(headers.get("Access-Control-Allow-Origin"), appOrigin);
  });

  await t.test("foreign origins, missing tokens and malformed bodies are refused before any work", async () => {
    const foreign = await call("POST", path + "/unpublish", { headers: { Origin: "https://evil.example" } });
    assert.deepEqual([foreign.status, foreign.json.error.code, foreign.headers.get("Access-Control-Allow-Origin")], [403, "ORIGIN_DENIED", null]);
    assert.equal((await call("GET", path, { token: null })).status, 401);
    const broken = await call("POST", path + "/trash", { body: undefined, headers: { "Content-Type": "application/json" } });
    assert.equal(broken.status, 400);
    const extra = await call("POST", path + "/trash", { body: { confirm: true, status: "PURGED" } });
    assert.deepEqual([extra.status, extra.json.error.code], [422, "INVALID_INPUT"]);
  });

  await t.test("errors never include stack traces or SQL", async () => {
    const { json } = await call("GET", "invitations/not-a-uuid", { status: 404 });
    assert.deepEqual(Object.keys(json.error).sort(), ["code", "message"]);
    assert.ok(!JSON.stringify(json).match(/at |SELECT|stack/i));
  });

  await t.test("customers cannot set server-owned state through the API", async () => {
    const response = await call("POST", path + "/publish", { body: { revision: 0, status: "ACTIVE", expiredAt: "2099-01-01T00:00:00Z" } });
    assert.equal(response.status, 422);
  });
});

test("§15 log redaction", () => {
  const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV";
  const safe = redactLog({
    requestId: "r-1", orderId: "o-1", attemptRef: "TMK-1", code: "STATUS_UNAVAILABLE",
    authorization: "Bearer " + jwt, serverKey: "SB-Mid-server-x", signature_key: "abc", password: "rahasia",
    email: "alice@temuaku.test", personalization: { groom_name: "Arka" }, groom_name: "Arka",
    message: "gagal untuk alice@temuaku.test dengan " + jwt,
  });
  assert.deepEqual([safe.requestId, safe.orderId, safe.attemptRef, safe.code], ["r-1", "o-1", "TMK-1", "STATUS_UNAVAILABLE"]);
  for (const key of ["authorization", "serverKey", "signature_key", "password"]) assert.equal(safe[key], "[redacted]");
  for (const key of ["email", "personalization", "groom_name"]) assert.equal(safe[key], "[personal]");
  assert.equal(safe.message, "gagal untuk [email] dengan [token]");
  const lines = [];
  createLogger("payments", { error: line => lines.push(line), warn() {}, log() {} }).error("failed", { token: "x", orderId: "o" });
  const entry = JSON.parse(lines[0]);
  assert.deepEqual([entry.level, entry.label, entry.token, entry.orderId], ["error", "payments", "[redacted]", "o"]);
});

test("§15 operational metrics come from the database", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const quiet = await operationalMetrics(db);
  assert.deepEqual(alerts(quiet), []);
  const mine = await purchase(db, alice);
  await db.query(`INSERT INTO public.storage_jobs (job_type, bucket, object_key, status, retry_count)
    VALUES ('DELETE_INVITATION_MEDIA','invitation-media','x/y/photos/z','FAILED',8)`);
  await db.query(`INSERT INTO public.payment_events (event_key, attempt_ref, gateway_status, payload_redacted, processing_status, last_error)
    VALUES ('k1','TMK-1-1','settlement','{}','PROCESSED','LATE_SETTLEMENT')`);
  await db.query("SELECT public.request_refund($1,$2,'Acara batal total')", [mine.orderId, alice]);
  const metrics = await operationalMetrics(db);
  assert.equal(metrics.storage.failedJobs, 1);
  assert.equal(metrics.payments.manualReviewPayments, 1);
  assert.equal(metrics.refunds.openRefunds, 1);
  assert.ok(Date.parse(metrics.generatedAt));
  assert.deepEqual(alerts(metrics).map(item => item.code).sort(), ["PAYMENT_MANUAL_REVIEW", "STORAGE_JOB_FAILED"]);
});
