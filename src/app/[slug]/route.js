import { handlePublicInvitation } from "@/lib/server/user-api/public-runtime";

// Public invitation page (User Backend PRD §11): /{slug}. Rendered per request from the pinned template version;
// expired links redirect to the homepage, other hidden states show a generic unavailable page.
export async function GET(request, { params }) {
  const { slug } = await params;
  return handlePublicInvitation(request, slug);
}
