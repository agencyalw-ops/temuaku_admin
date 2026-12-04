import assert from "node:assert/strict";
import { test } from "node:test";
import { createInvitationApi } from "../../src/lib/server/user-api/invitations.mjs";
import { createRefundApi } from "../../src/lib/server/user-api/refunds.mjs";
import { admin, alice, createDatabase, createTestApi, one, purchase } from "./setup.mjs";

test("§13 refund workflow", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const call = createTestApi(db, ({ transact }) => ({
    refunds: createRefundApi({ transact }),
    invitations: createInvitationApi({ transact, publicUrl: slug => "https://temuaku.test/" + slug }),
  }));
  const draft = await purchase(db, alice);
  const published = await purchase(db, alice);
  await db.query("SELECT public.publish_invitation($1,$2,clock_timestamp(),'arka-nara')", [published.invitationId, alice]);
  const quote = async orderId => (await call("GET", "orders/" + orderId + "/refund/quote", { status: 200 })).json.data;
  const reason = "Acara dibatalkan oleh keluarga.";

  await t.test("eligibility is 80% of the verified payment, floored, before first publication only", async () => {
    const eligible = await quote(draft.orderId);
    assert.deepEqual([eligible.eligible, eligible.paidAmount, eligible.eligibleAmount, eligible.percentage, eligible.roundingUnit],
      [true, "99000", "79000", 80, 1000]);
    const after = await quote(published.orderId);
    assert.deepEqual([after.eligible, after.reason, after.eligibleAmount], [false, "POLICY_PENDING", "0"]);
    assert.equal((await call("GET", "orders/" + draft.orderId + "/refund/quote", { token: "bob.verified.token" })).status, 404);
  });

  let refund;
  await t.test("a request needs a verified owner, a plain-text reason and an idempotency key", async () => {
    const path = "orders/" + draft.orderId + "/refunds";
    assert.equal((await call("POST", path, { token: "alice.unverified.token", body: { reason, idempotencyKey: "refund-key-01" } })).status, 403);
    assert.equal((await call("POST", path, { body: { reason: "pendek", idempotencyKey: "refund-key-01" } })).status, 422);
    assert.equal((await call("POST", path, { body: { reason: "<script>alert(1)</script> panjang", idempotencyKey: "refund-key-01" } })).status, 422);
    assert.equal((await call("POST", path, { body: { reason } })).status, 422);
    const response = await call("POST", path, { body: { reason, idempotencyKey: "refund-key-01" }, status: 201 });
    refund = response.json.data;
    assert.deepEqual([refund.status, refund.requestedAmount, refund.approvedAmount, refund.invitationId], ["REQUESTED", "79000", null, draft.invitationId]);
    const replay = await call("POST", path, { body: { reason, idempotencyKey: "refund-key-01" }, status: 200 });
    assert.equal(replay.json.data.id, refund.id);
    const duplicate = await call("POST", path, { body: { reason, idempotencyKey: "refund-key-02" } });
    assert.deepEqual([duplicate.status, duplicate.json.error.fields.reason], [409, "REFUND_IN_PROGRESS"]);
    const refused = await call("POST", "orders/" + published.orderId + "/refunds", { body: { reason, idempotencyKey: "refund-key-03" } });
    assert.deepEqual([refused.status, refused.json.error.code, refused.json.error.fields.reason], [422, "NOT_ELIGIBLE", "POLICY_PENDING"]);
  });

  await t.test("an open request freezes publication but does not revoke the entitlement", async () => {
    const view = (await call("GET", "invitations/" + draft.invitationId, { status: 200 })).json.data;
    assert.deepEqual([view.state, view.actions.publish.reason, view.refund.status], ["DRAFT", "REFUND_IN_PROGRESS", "REQUESTED"]);
    await assert.rejects(db.query("SELECT public.publish_invitation($1,$2)", [draft.invitationId, alice]), /refund is in progress/);
  });

  await t.test("history shows admin decisions; completion revokes the invitation", async () => {
    await db.query("SELECT public.review_refund($1,$2,true,79000,'Disetujui sebelum publikasi')", [admin, refund.id]);
    let detail = (await call("GET", "refunds/" + refund.id, { status: 200 })).json.data;
    assert.deepEqual([detail.status, detail.approvedAmount, detail.decisionNote], ["APPROVED", "79000", "Disetujui sebelum publikasi"]);
    // The admin service moves an approved refund to PROCESSING when the gateway refund starts.
    await db.query("UPDATE public.refunds SET status='PROCESSING' WHERE id=$1", [refund.id]);
    assert.equal((await call("GET", "refunds/" + refund.id, { status: 200 })).json.data.status, "PROCESSING");
    await db.query("SELECT public.complete_refund($1,'RF-TEST-1')", [refund.id]);
    detail = (await call("GET", "refunds/" + refund.id, { status: 200 })).json.data;
    assert.equal(detail.status, "COMPLETED");
    assert.ok(!("gatewayReference" in detail));
    const view = (await call("GET", "invitations/" + draft.invitationId, { status: 200 })).json.data;
    assert.equal(view.state, "REFUNDED");
    assert.deepEqual([(await quote(draft.orderId)).reason], ["REFUNDED"]);
    const list = (await call("GET", "refunds", { status: 200 })).json;
    assert.deepEqual([list.meta.total, list.data[0].id], [1, refund.id]);
    assert.equal((await call("GET", "refunds", { token: "bob.verified.token", status: 200 })).json.meta.total, 0);
    assert.equal((await call("GET", "refunds/" + refund.id, { token: "bob.verified.token" })).status, 404);
    assert.equal((await one(db, "SELECT status FROM public.invitations WHERE id=$1", [draft.invitationId])).status, "REVOKED");
  });

  await t.test("a rejected request can be submitted again", async () => {
    const another = await purchase(db, alice);
    const { json } = await call("POST", "orders/" + another.orderId + "/refunds", { body: { reason, idempotencyKey: "refund-key-04" }, status: 201 });
    await db.query("SELECT public.review_refund($1,$2,false,NULL,'Data tidak lengkap')", [admin, json.data.id]);
    assert.equal((await quote(another.orderId)).eligible, true);
    await call("POST", "orders/" + another.orderId + "/refunds", { body: { reason, idempotencyKey: "refund-key-05" }, status: 201 });
  });
});
