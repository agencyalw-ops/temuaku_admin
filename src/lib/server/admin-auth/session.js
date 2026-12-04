import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { redirect } from "next/navigation";
import { storagePool } from "../storage/postgres.mjs";
import { adminAuth, isAdminCookie, requestOrigin } from "./client";

let pool;
export function authPool() {
  pool ??= storagePool(process.env);
  return pool;
}

export async function activeAdminProfile(user) {
  if (!user?.id || !user.email_confirmed_at) return null;
  const { rows: [profile] } = await authPool().query(
    "SELECT id, full_name, email FROM public.profiles WHERE id=$1 AND role='SUPER_ADMIN' AND status='ACTIVE'",
    [user.id],
  );
  return profile ? {id:profile.id, name:profile.full_name, email:profile.email} : null;
}

export async function cookieAccessToken(request) {
  const store = await cookies();
  if (!store.getAll().some(isAdminCookie)) return null;
  const client = adminAuth({
    getAll: () => store.getAll(),
    setAll: changes => changes.forEach(({name,value,options}) => store.set(name,value,options)),
  }, requestOrigin(request));
  // The API independently verifies this token with Supabase Auth and checks the database profile.
  const { data } = await client.auth.getSession();
  return data.session?.access_token ?? null;
}

export const readAdminSession = cache(async () => {
  const store = await cookies();
  if (!store.getAll().some(isAdminCookie)) return null;
  await io();
  const client = adminAuth({getAll:()=>store.getAll(),setAll:()=>{}});
  const { data,error } = await client.auth.getUser();
  return error ? null : activeAdminProfile(data?.user);
});

export async function requireAdminPage() {
  const profile = await readAdminSession();
  if (!profile) redirect("/login");
  return profile;
}
