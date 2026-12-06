// User Backend PRD §03: profile, logout and account deletion request.
// Only name, phone number and avatar are customer-editable. Role, status, id and email never come from a request body; email
// changes go through Supabase Auth re-verification and are synced by ensure_customer_profile on the next call.
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { UserError, created, noContent, ok, route } from "./http.mjs";
import { normalizePhone } from "./phone.mjs";

const displayName = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f<>]/.test(value));
// Indonesian mobile number, stored as +628…; null removes it.
const phoneNumber = z.string().max(32).transform((value, context) => {
  const phone = normalizePhone(value);
  if (!phone) context.addIssue({ code: "custom", message: "Nomor HP tidak valid." });
  return phone ?? z.NEVER;
});

export function avatarUrlSchema(hosts) {
  return z.string().trim().max(500).refine(value => {
    const url = URL.parse(value);
    return Boolean(url && url.protocol === "https:" && !url.username && !url.password && hosts.has(url.hostname));
  });
}

function profileView(row, deletion) {
  return {
    id: row.id, fullName: row.full_name, email: row.email, phone: row.phone, avatarUrl: row.avatar_url, status: row.status,
    createdAt: row.created_at, updatedAt: row.updated_at,
    deletionRequest: deletion ? { id: deletion.id, status: deletion.status, createdAt: deletion.created_at } : null,
  };
}

// transact(work) runs work(db) in one transaction. signOut(token, scope) revokes Supabase refresh tokens.
export function createProfileApi({ transact, signOut, avatarHosts = new Set() }) {
  const update = z.strictObject({ fullName: displayName.optional(), phone: phoneNumber.nullable().optional(), avatarUrl: avatarUrlSchema(avatarHosts).nullable().optional() })
    .refine(value => Object.keys(value).length > 0);
  const deletion = z.strictObject({ confirm: z.literal(true), reason: z.string().trim().max(1000).optional() });
  const logout = z.strictObject({ scope: z.enum(["local", "global"]).default("local") });

  async function read(db, actor) {
    const { rows: [row] } = await db.query("SELECT * FROM public.profiles WHERE id=$1", [actor.id]);
    const { rows: [open] } = await db.query(
      "SELECT id,status,created_at FROM public.account_deletion_requests WHERE user_id=$1 AND status='REQUESTED'", [actor.id],
    );
    return { ...profileView(row, open), emailVerified: actor.emailVerified, provider: actor.provider };
  }

  return {
    routes: [
      route("GET", "profile", ({ actor }) => transact(db => read(db, actor)).then(ok)),
      route("PATCH", "profile", async ({ request, actor }) => {
        const input = await readJson(request, update, { limit: 4096 });
        return ok(await transact(async db => {
          await db.query(
            `UPDATE public.profiles SET full_name=coalesce($2,full_name),
               avatar_url=CASE WHEN $3 THEN $4 ELSE avatar_url END,
               phone=CASE WHEN $5 THEN $6 ELSE phone END, updated_at=clock_timestamp() WHERE id=$1`,
            [actor.id, input.fullName ?? null, input.avatarUrl !== undefined, input.avatarUrl ?? null,
              input.phone !== undefined, input.phone ?? null],
          );
          return read(db, actor);
        }));
      }),
      // Revokes the refresh token(s) of this session ("local") or of every device ("global"). The short-lived access
      // token stays valid until it expires, as with any Supabase session; the frontend discards it immediately.
      route("POST", "auth/logout", async ({ request }) => {
        const { scope } = await readJson(request, logout, { optional: true, limit: 1024 });
        const token = /^Bearer (.+)$/i.exec(request.headers.get("Authorization"))[1];
        await signOut(token, scope);
        return noContent;
      }, { limit: { group: "logout", max: 10 } }),
      // Request only: the account deletion/backup policy is still open (PRD §21), so nothing is revoked or removed
      // automatically. Financial history is always retained.
      route("POST", "account/deletion", async ({ request, actor }) => {
        const input = await readJson(request, deletion, { limit: 4096 });
        return created(await transact(async db => {
          const { rows: [row] } = await db.query(
            `INSERT INTO public.account_deletion_requests (user_id, reason) VALUES ($1,$2)
             ON CONFLICT (user_id) WHERE status='REQUESTED' DO NOTHING RETURNING id,status,created_at`,
            [actor.id, input.reason ?? ""],
          );
          if (!row) throw new UserError("INVALID_STATE", "Permintaan penghapusan akun sudah diajukan.");
          return { id: row.id, status: row.status, createdAt: row.created_at };
        }));
      }, { limit: { group: "account", max: 5 } }),
      route("DELETE", "account/deletion", async ({ actor }) => transact(async db => {
        const { rows } = await db.query(
          `UPDATE public.account_deletion_requests SET status='CANCELLED',updated_at=clock_timestamp()
           WHERE user_id=$1 AND status='REQUESTED' RETURNING id`, [actor.id],
        );
        if (!rows.length) throw new UserError("NOT_FOUND", "Tidak ada permintaan penghapusan akun yang aktif.");
        return noContent;
      }), { limit: { group: "account", max: 5 } }),
    ],
  };
}
