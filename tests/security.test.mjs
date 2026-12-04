import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { validateCss, validateHtml } from "../src/lib/server/storage/verify.mjs";
import { clientAddress, createLoginLimiter, loginLimits } from "../src/lib/server/admin-auth/limits.mjs";

const userA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const denied = error => error.code === "42501";

async function migratedDatabase() {
  const db = new PGlite();
  await db.exec(await readFile(new URL("../prisma/shadow-auth.sql", import.meta.url), "utf8"));
  // Reproduce Supabase: Prisma creates its bookkeeping table first, and new public objects are granted to client roles.
  await db.exec(`CREATE TABLE public._prisma_migrations (id varchar(36) PRIMARY KEY, migration_name varchar(255));
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
    GRANT ALL ON TABLE public._prisma_migrations TO anon, authenticated;`);
  const folders = (await readdir(new URL("../prisma/migrations/", import.meta.url), { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  for (const folder of folders) {
    await db.exec(await readFile(new URL(`../prisma/migrations/${folder}/migration.sql`, import.meta.url), "utf8"));
  }
  return { db, folders };
}

test("PRD 02 template safety rejects executable or external content", async t => {
  const rejected = {
    script: "<section><script>alert(1)</script></section>",
    eventHandler: "<div onclick=\"alert(1)\">x</div>",
    javascriptUrl: "<a href=\"javascript:alert(1)\">x</a>",
    externalLink: "<a href=\"https://evil.example\">x</a>",
    iframe: "<iframe src=\"https://evil.example\"></iframe>",
    form: "<form action=\"/x\"><button>x</button></form>",
    svg: "<svg onload=\"alert(1)\"></svg>",
    object: "<object data=\"x.swf\"></object>",
    embed: "<embed src=\"x\">",
    base: "<base href=\"https://evil.example\">",
    meta: "<meta http-equiv=\"refresh\" content=\"0;url=https://evil.example\">",
    styleAttribute: "<div style=\"background:url(https://evil.example/x.png)\">x</div>",
    externalImage: "<img src=\"https://evil.example/x.png\" alt=\"x\">",
    dataImage: "<img src=\"data:image/png;base64,AAAA\" alt=\"x\">",
    srcset: "<img src=\"{{image_1}}\" srcset=\"https://evil.example/x.png 2x\" alt=\"x\">",
    input: "<input name=\"password\">",
    doctype: "<!doctype html><div>x</div>",
  };
  for (const [name, html] of Object.entries(rejected)) {
    await t.test("html: " + name, () => assert.throws(() => validateHtml(html), error => error.code === "INVALID_CONTENT"));
  }
  const css = {
    import: "@import url(https://evil.example/x.css);",
    externalUrl: ".a{background:url(https://evil.example/x.png)}",
    dataUrl: ".a{background:url(data:image/png;base64,AAAA)}",
    imageSet: ".a{background:image-set(\"x.png\" 1x)}",
    externalFont: "@font-face{font-family:x;src:url(https://evil.example/x.woff2)}",
    closesStyle: ".a{color:red}</style><script>alert(1)</script>",
  };
  for (const [name, text] of Object.entries(css)) {
    await t.test("css: " + name, () => assert.throws(() => validateCss(text), error => error.code === "INVALID_CONTENT"));
  }
  await t.test("accepts a safe fragment, maps placeholder and local font", () => {
    validateHtml("<section data-section=\"cover\"><h1 class=\"t\">Ana &amp; Budi</h1><img src=\"{{image_1}}\" alt=\"Sampul\"><a href=\"{{maps_url}}\">Peta</a></section>");
    validateCss("@font-face{font-family:Lora;src:url(assets/lora.woff2)} .t{color:#333}");
  });
});

test("PRD 02 database is deny-by-default for client roles", async t => {
  const { db } = await migratedDatabase();
  t.after(() => db.close());
  const rows = async (sql, params) => (await db.query(sql, params)).rows;

  await t.test("every public table has RLS, including Prisma bookkeeping", async () => {
    assert.deepEqual(await rows(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity`), []);
  });

  await t.test("client roles only read the public catalog and their own profile", async () => {
    const grants = await rows(`SELECT c.relname, r.rolname, p.privilege FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN (VALUES ('anon'),('authenticated')) r(rolname)
      CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege)
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m') AND has_table_privilege(r.rolname, c.oid, p.privilege)
      ORDER BY 1,2,3`);
    assert.deepEqual(grants.map(row => row.relname + ":" + row.rolname + ":" + row.privilege), [
      "featured_catalog:anon:SELECT", "featured_catalog:authenticated:SELECT", "profiles:authenticated:SELECT",
      "published_catalog:anon:SELECT", "published_catalog:authenticated:SELECT",
    ]);
  });

  await t.test("no database function is executable by client roles", async () => {
    assert.deepEqual(await rows(`SELECT p.proname, r.rolname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      CROSS JOIN (VALUES ('anon'),('authenticated')) r(rolname)
      WHERE n.nspname='public' AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')`), []);
  });

  await t.test("objects created later stay closed to client roles", async () => {
    await db.exec("CREATE TABLE public.probe_table (id int); CREATE FUNCTION public.probe_fn() RETURNS int LANGUAGE sql AS 'SELECT 1';");
    const { rows: [probe] } = await db.query(`SELECT has_table_privilege('anon','public.probe_table','SELECT') AS anon_read,
      has_table_privilege('authenticated','public.probe_table','TRUNCATE') AS user_truncate,
      has_function_privilege('anon','public.probe_fn()','EXECUTE') AS anon_execute`);
    assert.deepEqual(probe, { anon_read: false, user_truncate: false, anon_execute: false });
    await db.exec("DROP TABLE public.probe_table; DROP FUNCTION public.probe_fn();");
  });

  await t.test("registration rows are USER and customers cannot escalate or read others", async () => {
    for (const [id, email] of [[userA, "a@example.test"], [userB, "b@example.test"]]) {
      await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, email]);
      await db.query("INSERT INTO public.profiles (id, full_name, email) VALUES ($1, 'Uji', $2)", [id, email]);
    }
    assert.deepEqual((await rows("SELECT DISTINCT role FROM public.profiles")).map(row => row.role), ["USER"]);
    await db.exec("SET ROLE authenticated");
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [userA]);
      assert.deepEqual(await rows("SELECT id, role FROM public.profiles"), [{ id: userA, role: "USER" }]);
      await assert.rejects(db.query("UPDATE public.profiles SET role='SUPER_ADMIN' WHERE id=$1", [userA]), denied);
      await assert.rejects(db.query("UPDATE public.profiles SET status='ACTIVE' WHERE id=$1", [userA]), denied);
      await assert.rejects(db.query("INSERT INTO public.profiles (id, full_name, email, role) VALUES (gen_random_uuid(), 'x', 'x@x.test', 'SUPER_ADMIN')"), denied);
      for (const table of ["orders", "payments", "invitations", "refunds", "vouchers", "audit_logs", "platform_settings", "admin_rate_limits", "_prisma_migrations"]) {
        await assert.rejects(db.query(`SELECT 1 FROM public.${table} LIMIT 1`), denied, table);
      }
      await assert.rejects(db.query("SELECT public.request_refund(gen_random_uuid(), $1, 'x')", [userA]), denied);
      await assert.rejects(db.query("SELECT public.admin_rate_hit('x', 1, 60)"), denied);
    } finally {
      await db.exec("RESET ROLE");
    }
    await db.exec("SET ROLE anon");
    try {
      await assert.rejects(db.query("SELECT 1 FROM public.profiles"), denied);
      await assert.rejects(db.query("TRUNCATE public._prisma_migrations"), denied);
      assert.ok(Array.isArray(await rows("SELECT * FROM public.published_catalog")));
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  await t.test("login throttling is shared per email and per client address", async () => {
    const limiter = createLoginLimiter(() => db);
    for (let attempt = 0; attempt < loginLimits.email; attempt++) assert.equal(await limiter.admit("Admin@Example.test", "10.0.0.1"), true);
    assert.equal(await limiter.admit("admin@example.test", "10.0.0.2"), false, "email limit ignores letter case and address");
    await limiter.reset("admin@example.test");
    assert.equal(await limiter.admit("admin@example.test", "10.0.0.3"), true, "a successful login clears the email counter");
    const other = createLoginLimiter(() => db);
    let allowed = 0;
    for (let attempt = 0; attempt < loginLimits.address + 2; attempt++) if (await other.admit(`user${attempt}@example.test`, "10.9.9.9")) allowed++;
    assert.equal(allowed, loginLimits.address, "a second instance shares the address counter");
    const offline = createLoginLimiter(() => ({ query: () => Promise.reject(new Error("down")) }));
    for (let attempt = 0; attempt < loginLimits.email; attempt++) assert.equal(await offline.admit("x@example.test", "1.1.1.1"), true);
    assert.equal(await offline.admit("x@example.test", "1.1.1.1"), false, "falls back to local counters");
    const request = address => new Request("https://admin.test", { headers: address });
    assert.equal(clientAddress(request({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" })), "203.0.113.9");
    assert.equal(clientAddress(request({})), "unknown");
  });
});
