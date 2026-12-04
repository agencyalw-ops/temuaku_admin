// User Backend PRD §10: public invitation slugs. The database (publish_invitation) is authoritative: it normalizes the
// base again, refuses reserved routes, and adds a random suffix on collision. This module builds the base from the
// couple names and lets the public route reject reserved paths early. Keep reservedSlugs equal to
// public.is_reserved_slug (tests/user/publication.test.mjs compares them).
export const reservedSlugs = Object.freeze([
  "about", "account", "admin", "akun", "api", "assets", "auth", "bantuan", "blog", "catalog", "checkout", "contact", "dashboard", "demo",
  "editor", "favicon", "harga", "health", "help", "invitations", "katalog", "kebijakan", "kontak", "login", "logout",
  "masuk", "media", "orders", "pesanan", "preview", "pricing", "privacy", "profil", "profile", "public", "register",
  "robots", "settings", "signup", "sitemap", "static", "support", "syarat", "templates", "temuaku", "tentang",
  "terms", "undangan", "webhooks", "www",
]);
const reserved = new Set(reservedSlugs);

export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isReservedSlug(slug) {
  return reserved.has(slug);
}

// Valid public slug shape (≤ 80 characters, lowercase words joined by hyphens) that is not an application route.
export function isPublicSlug(slug) {
  return typeof slug === "string" && slug.length <= 80 && slugPattern.test(slug) && !reserved.has(slug);
}

// "Arka & Nara" -> "arka-nara". Accents are folded to ASCII; anything else becomes a separator. Empty -> "undangan".
export function slugBase(names) {
  const text = (Array.isArray(names) ? names.join(" ") : String(names ?? ""))
    .normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
  const base = text.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return base || "undangan";
}
