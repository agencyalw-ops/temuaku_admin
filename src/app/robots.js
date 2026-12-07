// robots.txt of the admin/API origin (SEO PRD P0). Without this file /robots.txt reached the public invitation route
// ([slug]). Admin, login and API paths are not crawled. Customer invitations (/{slug}) stay crawlable so crawlers can
// read their "noindex, nofollow, noimageindex" header: blocking them would let a shared link be listed without content.
// Every response of this origin carries that header anyway (next.config.ts). No sitemap: nothing here is public.
export default function robots() {
  return {
    rules: [
      { userAgent: "*", disallow: ["/admin", "/login", "/auth/", "/api/"] },
      { userAgent: "GPTBot", disallow: "/" },
    ],
  };
}
