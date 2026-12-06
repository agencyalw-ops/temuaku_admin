// User Backend PRD §03: customer authentication.
// Registration, email verification, login, Google OAuth (PKCE) and password reset use Supabase Auth directly from the
// customer frontend; this backend never runs a parallel auth system. Every API call verifies the bearer access token
// with Supabase Auth and reads role/status from public.profiles, which only the server can change.
import { ApiError, UserError } from "./http.mjs";
import { normalizePhone } from "./phone.mjs";

const transient = error => error && (error.status === 0 || error.status === 429 || error.status >= 500);

// authUser(token) -> { data: { user }, error } (supabase.auth.getUser). db: anything with query().
export function createAuthenticator({ authUser, db }) {
  return async function authenticate(token) {
    let result;
    try { result = await authUser(token); }
    catch { throw new ApiError(503, "AUTH_UNAVAILABLE", "Autentikasi tidak dapat diverifikasi."); }
    const { data, error } = result ?? {};
    if (transient(error)) {
      throw new ApiError(503, "AUTH_UNAVAILABLE", "Autentikasi tidak dapat diverifikasi.");
    }
    const user = data?.user;
    if (error || !user?.id || !user.email) throw new ApiError(401, "UNAUTHENTICATED", "Sesi tidak valid. Silakan masuk kembali.");
    const name = user.user_metadata?.full_name ?? user.user_metadata?.name ?? "";
    // The phone number from the registration form is used only when the profile is first created.
    const phone = normalizePhone(user.user_metadata?.phone_number);
    const { rows: [profile] } = await db.query(
      "SELECT * FROM public.ensure_customer_profile($1,$2,$3,$4)", [user.id, user.email.toLowerCase(), String(name).slice(0, 120), phone],
    );
    return {
      id: user.id,
      email: profile.email,
      name: profile.full_name,
      emailVerified: Boolean(user.email_confirmed_at),
      role: profile.role,
      status: profile.status,
      provider: user.app_metadata?.provider ?? "email",
    };
  };
}

// Purchases and other money-moving actions require a verified email (BR-02).
export function requireVerified(actor) {
  if (!actor?.emailVerified) throw new UserError("EMAIL_NOT_VERIFIED", "Verifikasi email Anda sebelum melanjutkan.");
  return actor;
}

// OAuth and email links may carry a "next" target. Only same-site relative paths are accepted; everything else
// (absolute URLs, protocol-relative //host, backslashes, control characters) falls back to the given default.
export function safeRedirectPath(target, fallback = "/dashboard") {
  if (typeof target !== "string" || target.length > 512) return fallback;
  if (!target.startsWith("/") || target.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(target)) return fallback;
  const parsed = URL.parse(target, "https://temuaku.invalid");
  if (!parsed || parsed.origin !== "https://temuaku.invalid") return fallback;
  return parsed.pathname + parsed.search + parsed.hash;
}
