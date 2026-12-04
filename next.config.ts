import type { NextConfig } from "next";

// PRD 02: the admin is never framed (clickjacking), never sniffed, and leaks no referrer or device APIs.
// Template previews keep their own stricter sandbox CSP from the engine; directives here only add restrictions.
const securityHeaders = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  cacheComponents: true,
  experimental: {
    // Reuse visited admin pages in the client router for 2 minutes instead of asking the server on every
    // back/forward navigation. Pages only render the shell; data comes from the API, which still checks the
    // session and SUPER_ADMIN role on every request. Logout reloads the page, which clears this cache.
    staleTimes: { dynamic: 120 },
  },
  partialPrefetching: true,
  reactCompiler: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
