import { handleCatalog } from "@/lib/server/user-api/catalog-runtime";

// Public catalog (User Backend PRD §05): GET /api/catalog/templates, /templates/[slug], /templates/[slug]/preview,
// /templates/[slug]/try-on ("Coba edit" markers), /categories, /collection, /bundles. CORS follows USER_APP_ORIGINS.
async function dispatch(request, { params }) {
  const { path } = await params;
  return handleCatalog(request, path);
}

export { dispatch as GET, dispatch as OPTIONS };
