import assert from "node:assert/strict";
import { test } from "node:test";
import { requireVerified, safeRedirectPath } from "../../src/lib/server/user-api/auth.mjs";
import { createProfileApi } from "../../src/lib/server/user-api/profile.mjs";
import { alice, bob, createDatabase, createTestApi } from "./setup.mjs";

test("§03 authentication and profile", async t => {
  const db = await createDatabase({ seed: false });
  t.after(() => db.close());
  const signedOut = [];
  const call = createTestApi(db, ({ transact }) => ({
    profile: createProfileApi({ transact, signOut: async (token, scope) => signedOut.push([token, scope]),
      avatarHosts: new Set(["project.supabase.co"]) }),
  }));

  await t.test("first verified call creates a USER profile; invalid tokens are rejected", async () => {
    assert.equal((await call("GET", "profile", { token: "nobody.verified.token" })).status, 401);
    const { json } = await call("GET", "profile", { status: 200 });
    assert.equal(json.data.id, alice);
    assert.equal(json.data.fullName, "Alice");
    assert.equal(json.data.emailVerified, true);
    assert.equal(json.data.deletionRequest, null);
    assert.equal(json.data.role, undefined);
    const { rows: [row] } = await db.query("SELECT role, status FROM public.profiles WHERE id=$1", [alice]);
    assert.deepEqual(row, { role: "USER", status: "ACTIVE" });
    const unverified = await call("GET", "profile", { token: "bob.unverified.token", status: 200 });
    assert.equal(unverified.json.data.emailVerified, false);
  });

  await t.test("only name and avatar can change; role escalation is rejected", async () => {
    const updated = await call("PATCH", "profile", { body: { fullName: "  Alice Wijaya ", avatarUrl: "https://project.supabase.co/a.webp" }, status: 200 });
    assert.equal(updated.json.data.fullName, "Alice Wijaya");
    assert.equal(updated.json.data.avatarUrl, "https://project.supabase.co/a.webp");
    for (const body of [{ role: "SUPER_ADMIN" }, { fullName: "A", status: "ACTIVE" }, { id: bob }, { email: "x@y.z" }, {},
      { fullName: "<script>" }, { avatarUrl: "http://project.supabase.co/a.webp" }, { avatarUrl: "https://evil.example/a.webp" },
      { avatarUrl: "javascript:alert(1)" }]) {
      assert.equal((await call("PATCH", "profile", { body })).status, 422, JSON.stringify(body));
    }
    const { rows: [row] } = await db.query("SELECT role FROM public.profiles WHERE id=$1", [alice]);
    assert.equal(row.role, "USER");
    const cleared = await call("PATCH", "profile", { body: { avatarUrl: null }, status: 200 });
    assert.equal(cleared.json.data.avatarUrl, null);
  });

  await t.test("phone number: copied once from sign-up metadata when valid, then changed only through PATCH", async () => {
    assert.equal((await call("GET", "profile", { status: 200 })).json.data.phone, "+6281234567890");
    assert.equal((await call("GET", "profile", { token: "bob.verified.token", status: 200 })).json.data.phone, null);
    for (const [input, stored] of [["+62 813-1111-2222", "+6281311112222"], ["6285712345678", "+6285712345678"], ["(0821) 999 8888", "+628219998888"]]) {
      assert.equal((await call("PATCH", "profile", { body: { phone: input }, status: 200 })).json.data.phone, stored, input);
    }
    for (const phone of ["0812", "021-1234-5678", "08123456789012345", "0812abc4567", "+1 415 555 0100", 812345678, ""]) {
      assert.equal((await call("PATCH", "profile", { body: { phone } })).status, 422, String(phone));
    }
    assert.equal((await call("PATCH", "profile", { body: { phone: null }, status: 200 })).json.data.phone, null);
    // Not refilled from metadata on later calls.
    assert.equal((await call("GET", "profile", { status: 200 })).json.data.phone, null);
    await assert.rejects(db.query("UPDATE public.profiles SET phone='08123456789' WHERE id=$1", [alice]), /profiles_phone_check/);
    await call("PATCH", "profile", { body: { phone: "0812-3456-7890" }, status: 200 });
  });

  await t.test("customers only see their own profile", async () => {
    const own = await call("GET", "profile", { token: "bob.verified.token", status: 200 });
    assert.equal(own.json.data.id, bob);
    assert.notEqual(own.json.data.fullName, "Alice Wijaya");
  });

  await t.test("suspended accounts can read but not change", async () => {
    await db.query("UPDATE public.profiles SET status='SUSPENDED' WHERE id=$1", [bob]);
    assert.equal((await call("GET", "profile", { token: "bob.verified.token" })).status, 200);
    const blocked = await call("PATCH", "profile", { token: "bob.verified.token", body: { fullName: "Bob" } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.error.code, "ACCOUNT_SUSPENDED");
    await db.query("UPDATE public.profiles SET status='ACTIVE' WHERE id=$1", [bob]);
  });

  await t.test("email changes verified by Supabase are synced; role is never taken from auth metadata", async () => {
    await db.query("UPDATE public.profiles SET email='old@temuaku.test' WHERE id=$1", [alice]);
    const { json } = await call("GET", "profile", { status: 200 });
    assert.equal(json.data.email, "alice@temuaku.test");
  });

  await t.test("logout revokes the session through Supabase Auth", async () => {
    await call("POST", "auth/logout", { status: 204 });
    await call("POST", "auth/logout", { body: { scope: "global" }, status: 204 });
    assert.deepEqual(signedOut, [["alice.verified.token", "local"], ["alice.verified.token", "global"]]);
    assert.equal((await call("POST", "auth/logout", { body: { scope: "everyone" } })).status, 422);
  });

  await t.test("account deletion is a single open request that can be cancelled", async () => {
    assert.equal((await call("POST", "account/deletion", { body: { reason: "x" } })).status, 422);
    const first = await call("POST", "account/deletion", { body: { confirm: true, reason: "Tidak dipakai lagi" }, status: 201 });
    assert.equal(first.json.data.status, "REQUESTED");
    assert.equal((await call("POST", "account/deletion", { body: { confirm: true } })).status, 409);
    const profile = await call("GET", "profile", { status: 200 });
    assert.equal(profile.json.data.deletionRequest.id, first.json.data.id);
    await call("DELETE", "account/deletion", { status: 204 });
    assert.equal((await call("DELETE", "account/deletion")).status, 404);
    assert.equal((await call("GET", "profile")).json.data.deletionRequest, null);
    const { rows } = await db.query("SELECT status FROM public.account_deletion_requests WHERE user_id=$1", [alice]);
    assert.deepEqual(rows.map(row => row.status), ["CANCELLED"]);
  });

  await t.test("verified email gate and safe redirects", () => {
    assert.throws(() => requireVerified({ emailVerified: false }), error => error.code === "EMAIL_NOT_VERIFIED");
    assert.equal(requireVerified({ emailVerified: true }).emailVerified, true);
    assert.equal(safeRedirectPath("/editor/abc?x=1#top"), "/editor/abc?x=1#top");
    for (const unsafe of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "dashboard", "/\nx", null]) {
      assert.equal(safeRedirectPath(unsafe), "/dashboard", String(unsafe));
    }
  });
});
