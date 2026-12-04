import assert from "node:assert/strict";
import { test } from "node:test";

// The admin client cache: revisiting data must not refetch, changes must revalidate, and duplicate requests share one call.
const calls = [];
const gates = [];
const priorities = new Map();
let failing = null;
globalThis.window = globalThis;
globalThis.document = { visibilityState: "visible", addEventListener() {} };
globalThis.fetch = async (url, init) => {
  calls.push(init.method + " " + url);
  priorities.set(url, init.priority);
  if (url === failing) { await new Promise(resolve => gates.push(resolve)); return new Response("{}", { status: 503 }); }
  await new Promise(resolve => gates.push(resolve));
  const body = init.method === "GET" ? { data: { url, call: calls.length } } : { data: {} };
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
};
const { adminRequest, listDefaults, listPath, loadAdminResource, peekAdminResource, preloadAdminResources } =
  await import("../src/components/admin/live/request.js");
const { adminPreloadPaths } = await import("../src/components/admin/live/preload.js");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const releaseOne = async () => { gates.shift()?.(); for (let index = 0; index < 5; index++) await new Promise(resolve => setImmediate(resolve)); };
const settle = async () => {
  while (gates.length) gates.shift()();
  for (let index = 0; index < 5; index++) await new Promise(resolve => setImmediate(resolve));
};

test("admin data cache", async t => {
  await t.test("one request for repeated and simultaneous reads", async () => {
    loadAdminResource("templates?page=1");
    loadAdminResource("templates?page=1");
    await settle();
    loadAdminResource("templates?page=1");
    await settle();
    assert.deepEqual(calls, ["GET /api/admin/templates?page=1"]);
    assert.equal(peekAdminResource("templates?page=1").result.data.call, 1);
  });

  await t.test("a successful change keeps showing old data but revalidates on the next visit", async () => {
    calls.length = 0;
    const change = adminRequest("templates/1", { method: "PATCH", body: { name: "Baru" } });
    await settle();
    await change;
    const entry = peekAdminResource("templates?page=1");
    assert.equal(entry.stale, true);
    assert.equal(entry.result.data.call, 1, "old data stays visible");
    loadAdminResource("templates?page=1");
    await settle();
    assert.deepEqual(calls, ["PATCH /api/admin/templates/1", "GET /api/admin/templates?page=1"]);
    assert.equal(peekAdminResource("templates?page=1").stale, false);
  });

  await t.test("an answer that started before a change stays stale", async () => {
    calls.length = 0;
    loadAdminResource("orders", true);
    const change = adminRequest("orders/1/apply-extension", { method: "POST", body: {} });
    await settle();
    await change;
    assert.equal(peekAdminResource("orders").stale, true);
  });

  await t.test("an explicit reload always asks the server", async () => {
    calls.length = 0;
    loadAdminResource("templates?page=1", true);
    await settle();
    assert.deepEqual(calls, ["GET /api/admin/templates?page=1"]);
  });

  await t.test("preloading waits for the open page, then fetches one low-priority path at a time", async () => {
    calls.length = 0;
    loadAdminResource("dashboard-now");
    preloadAdminResources(["pre-a", "pre-b", "pre-c"], { delay: 0 });
    await wait(400);
    assert.deepEqual(calls, ["GET /api/admin/dashboard-now"], "nothing preloads while the page is loading");
    await releaseOne();
    await wait(400);
    assert.deepEqual(calls.slice(1), ["GET /api/admin/pre-a"], "one preload at a time");
    assert.equal(priorities.get("/api/admin/pre-a"), "low");
    assert.equal(priorities.get("/api/admin/dashboard-now"), "high");

    // The admin opens another page: it is requested at once, and the queue holds until it has arrived.
    loadAdminResource("invitations-now");
    assert.equal(calls.at(-1), "GET /api/admin/invitations-now");
    await releaseOne(); // pre-a arrives
    await wait(400);
    assert.equal(calls.includes("GET /api/admin/pre-b"), false, "queue waits for the page");
    await releaseOne(); // invitations arrive
    await wait(400);
    assert.equal(calls.at(-1), "GET /api/admin/pre-b");

    // Opening a page that is already preloading shares that request.
    const before = calls.length;
    loadAdminResource("pre-b");
    assert.equal(calls.length, before);
    await releaseOne();
    await wait(400);
    await releaseOne();
    assert.deepEqual(calls.slice(before), ["GET /api/admin/pre-c"]);
    assert.ok(peekAdminResource("pre-a").result && peekAdminResource("pre-c").result);
  });

  await t.test("a failed preload leaves no error behind for the page", async () => {
    failing = "/api/admin/pre-broken";
    preloadAdminResources(["pre-broken"], { delay: 0 });
    await wait(50);
    await releaseOne();
    assert.equal(peekAdminResource("pre-broken"), undefined);
  });

  await t.test("preload paths match the paths pages request", () => {
    assert.equal(listPath("orders", listDefaults()), "orders?page=1&limit=20");
    assert.equal(listPath("refunds", listDefaults({ status: "REQUESTED" })), "refunds?page=1&limit=20&status=REQUESTED");
    assert.equal(listPath("audit-logs", listDefaults({ resourceId: undefined })), "audit-logs?page=1&limit=20");
    assert.ok(adminPreloadPaths.includes("invitations?page=1&limit=20"));
    assert.equal(new Set(adminPreloadPaths).size, adminPreloadPaths.length);
  });
});
