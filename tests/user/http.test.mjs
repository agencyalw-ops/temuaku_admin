import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ok, parseOrigins, route, userHttp } from "../../src/lib/server/user-api/http.mjs";

const appOrigin = "https://temuaku.com";
function handler({ limit } = {}) {
  return userHttp({
    routes: [
      route("GET", "public", () => ok({ public: true }), { auth: "none" }),
      route("GET", "me", ({ actor }) => ok({ id: actor.id })),
      route("POST", "me", ({ actor }) => ok({ id: actor.id })),
      route("GET", "items/:id", ({ params }) => ok(params), { auth: "none", limit }),
    ],
    allowedOrigins: () => parseOrigins(appOrigin),
    sameOrigin: () => "https://admin.temuaku.com",
    authenticate: async token => {
      if (token === "a.b.suspended") return { id: "s", status: "SUSPENDED" };
      if (token !== "a.b.c") throw new ApiError(401, "UNAUTHENTICATED", "Sesi tidak valid.");
      return { id: "u1", status: "ACTIVE" };
    },
  });
}
const call = (handle, method, path, headers = {}) =>
  handle(new Request("https://api.test/api/user/" + path.join("/"), { method, headers }), path);

test("§02 customer HTTP layer: CORS allowlist, bearer auth, routing, and limits", async t => {
  const handle = handler();
  await t.test("CORS preflight and responses only for allowed origins", async () => {
    const preflight = await call(handle, "OPTIONS", ["me"], { Origin: appOrigin });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), appOrigin);
    assert.match(preflight.headers.get("Access-Control-Allow-Headers"), /Authorization/);
    const denied = await call(handle, "GET", ["public"], { Origin: "https://evil.example" });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("Access-Control-Allow-Origin"), null);
    const same = await call(handle, "GET", ["public"], { Origin: "https://admin.temuaku.com" });
    assert.equal(same.status, 200);
    const plain = await call(handle, "GET", ["public"]);
    assert.deepEqual(await plain.json(), { data: { public: true } });
    assert.equal(plain.headers.get("Cache-Control"), "private, no-store");
    assert.match(plain.headers.get("X-Request-Id"), /^[0-9a-f-]{36}$/);
  });
  await t.test("bearer token required; cookies are never used", async () => {
    assert.equal((await call(handle, "GET", ["me"])).status, 401);
    assert.equal((await call(handle, "GET", ["me"], { Cookie: "sb-access-token=a.b.c" })).status, 401);
    assert.equal((await call(handle, "GET", ["me"], { Authorization: "Bearer x.y.z" })).status, 401);
    const me = await call(handle, "GET", ["me"], { Authorization: "Bearer a.b.c" });
    assert.deepEqual(await me.json(), { data: { id: "u1" } });
  });
  await t.test("suspended accounts can read but not change anything", async () => {
    assert.equal((await call(handle, "GET", ["me"], { Authorization: "Bearer a.b.suspended" })).status, 200);
    const blocked = await call(handle, "POST", ["me"], { Authorization: "Bearer a.b.suspended" });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error.code, "ACCOUNT_SUSPENDED");
  });
  await t.test("unknown paths, wrong methods, and params", async () => {
    assert.equal((await call(handle, "GET", ["nothing"])).status, 404);
    assert.equal((await call(handle, "DELETE", ["me"])).status, 405);
    assert.deepEqual((await (await call(handle, "GET", ["items", "abc"])).json()).data, { id: "abc" });
  });
  await t.test("rate limit per client and group", async () => {
    const limited = handler({ limit: { group: "items", max: 2 } });
    const headers = { "X-Forwarded-For": "203.0.113.50" };
    assert.equal((await call(limited, "GET", ["items", "1"], headers)).status, 200);
    assert.equal((await call(limited, "GET", ["items", "2"], headers)).status, 200);
    const third = await call(limited, "GET", ["items", "3"], headers);
    assert.equal(third.status, 429);
    assert.equal(third.headers.get("Retry-After"), "60");
    assert.equal((await call(limited, "GET", ["items", "4"], { "X-Forwarded-For": "203.0.113.51" })).status, 200);
  });
  await t.test("origin configuration is validated", () => {
    assert.deepEqual([...parseOrigins(" https://temuaku.com , http://localhost:3000 ")], ["https://temuaku.com", "http://localhost:3000"]);
    assert.throws(() => parseOrigins("https://temuaku.com/path"));
  });
});
