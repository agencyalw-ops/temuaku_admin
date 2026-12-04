import "server-only";
import { createServerClient } from "@supabase/ssr";

export const adminCookie = "temuaku-admin-auth";

export function requestOrigin(request) {
  if (process.env.APP_ORIGIN) return new URL(process.env.APP_ORIGIN).origin;
  const internal = new URL(request.url);
  const host = request.headers.get("host");
  if (host && /^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]+)?$/i.test(host)) {
    return new URL(internal.protocol+"//"+host).origin;
  }
  return internal.origin;
}

export function adminAuth(cookies, origin) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Supabase Auth is not configured.");
  return createServerClient(url, key, {
    cookies,
    cookieOptions: { name: adminCookie, path: "/", httpOnly: true, sameSite: "lax", secure: origin?.startsWith("https://") ?? true },
    global: { fetch: (input, init) => fetch(input, {
      ...init,
      cache: "no-store",
      signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    }) },
  });
}

export function isAdminCookie({ name }) {
  return name === adminCookie || name.startsWith(adminCookie + ".");
}
