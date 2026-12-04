import assert from "node:assert/strict";
import { test } from "node:test";

// The admin client cache: revisiting data must not refetch, changes must revalidate, and duplicate requests share one call.
const calls = [];
const gates = [];
globalThis.fetch = async (url, init) => {
  calls.push(init.method + " " + url);
  await new Promise(resolve => gates.push(resolve));
  const body = init.method === "GET" ? { data: { url, call: calls.length } } : { data: {} };
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
};
const { adminRequest, loadAdminResource, peekAdminResource } = await import("../src/components/admin/live/request.js");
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
});
