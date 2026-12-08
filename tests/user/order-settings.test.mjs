import assert from "node:assert/strict";
import { test } from "node:test";
import { createCatalogApi as createAdminCatalogApi } from "../../src/lib/server/admin-api/catalog.mjs";
import { secureDatabase } from "../../src/lib/server/admin-api/db.mjs";
import { createCatalogApi, createCatalogQueries } from "../../src/lib/server/user-api/catalog.mjs";
import { createCheckoutApi } from "../../src/lib/server/user-api/checkout.mjs";
import { admin, catalogItems, createDatabase, createTestApi, one } from "./setup.mjs";

// Assisted Order PRD v1.4 §3: service mode and WhatsApp number in platform_settings, enforced by the backend.
test("assisted ordering: default mode, admin settings, public settings and checkout enforcement", async t => {
  const db = await createDatabase({ serviceMode: null });
  t.after(() => db.close());
  const transact = work => db.transaction(work);
  const adminCatalog = createAdminCatalogApi({ secured: secureDatabase(transact), storage: {}, drafts: {} });
  const payments = { startPayment() { throw new Error("no gateway in this test"); } };
  const call = createTestApi(db, () => ({
    catalog: createCatalogApi({ queries: createCatalogQueries({ db, storageOrigin: "https://storage.test" }), demo() {}, tryOnShell() {} }),
    checkout: createCheckoutApi({ transact, payments }),
  }));
  const { templates: [{ id: template }], bundle } = await catalogItems(db);
  const order = () => call("POST", "orders", { body: { templateId: template, bundleId: bundle, idempotencyKey: "assisted-" + Math.random() } });
  const orders = async () => Number((await one(db, "SELECT count(*) AS n FROM public.orders")).n);

  // No setting saved: the soft-launch default, and new self-service orders fail closed.
  const initial = await adminCatalog.orderSettings(admin);
  assert.deepEqual(initial, { serviceMode: "ADMIN_ASSISTED", whatsappNumber: null, revision: "0" });
  const publicSettings = await call("GET", "order-settings", { token: null, status: 200 });
  assert.equal(publicSettings.json.data.serviceMode, "ADMIN_ASSISTED");
  const blocked = await order();
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.error.code, "SELF_SERVICE_DISABLED");
  assert.equal(await orders(), 0);

  // Invalid number and stale revision are refused; nothing is written.
  await assert.rejects(adminCatalog.updateOrderSettings(admin, { serviceMode: "HYBRID", whatsappNumber: "12345", revision: "0", reason: "uji" }),
    error => error.status === 422 && error.code === "INVALID_WHATSAPP");
  await assert.rejects(adminCatalog.updateOrderSettings(admin, { serviceMode: "HYBRID", whatsappNumber: "", revision: "stale", reason: "uji" }),
    error => error.status === 409);
  assert.equal((await one(db, "SELECT count(*) AS n FROM public.platform_settings WHERE key LIKE 'order.%'")).n, 0);

  // A valid change is normalized, audited and served to the public catalog (digits only for wa.me).
  const saved = await adminCatalog.updateOrderSettings(admin,
    { serviceMode: "HYBRID", whatsappNumber: "0812-3456-7890", revision: "0", reason: "Soft launch" });
  assert.equal(saved.serviceMode, "HYBRID");
  assert.equal(saved.whatsappNumber, "+6281234567890");
  assert.notEqual(saved.revision, "0");
  const log = await one(db, "SELECT reason, previous_values, new_values FROM public.audit_logs WHERE action='UPDATE_ORDER_SETTINGS'");
  assert.equal(log.reason, "Soft launch");
  assert.deepEqual(log.previous_values, { serviceMode: "ADMIN_ASSISTED", whatsappNumber: null });
  assert.deepEqual(log.new_values, { serviceMode: "HYBRID", whatsappNumber: "+6281234567890" });
  const shown = (await call("GET", "order-settings", { token: null, status: 200 })).json.data;
  assert.deepEqual(shown, { serviceMode: "HYBRID", whatsappNumber: "+6281234567890", whatsappDigits: "6281234567890" });

  // Hybrid keeps the website checkout open.
  await order().then(response => assert.equal(response.status, 201, JSON.stringify(response.json)));
  assert.equal(await orders(), 1);

  // Back to assisted: new orders close again; the existing order is untouched. Clearing the number removes it.
  const back = await adminCatalog.updateOrderSettings(admin, { serviceMode: "ADMIN_ASSISTED", whatsappNumber: "", revision: saved.revision, reason: "Tutup" });
  assert.equal(back.whatsappNumber, null);
  assert.equal((await order()).status, 403);
  assert.equal(await orders(), 1);
  assert.equal((await one(db, "SELECT status FROM public.orders")).status, "PENDING");

  // A malformed stored mode also fails closed.
  await db.query("UPDATE public.platform_settings SET value='\"SOMETHING\"'::jsonb WHERE key='order.service_mode'");
  assert.equal((await order()).status, 403);
});
