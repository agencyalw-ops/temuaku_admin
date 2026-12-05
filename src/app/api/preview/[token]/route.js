import { handleOwnerPreview } from "@/lib/server/user-api/public-runtime";

// Owner's private draft preview (User Backend PRD §11). Links come from GET /api/user/invitations/[id]/preview.
export async function GET(_request, { params }) {
  const { token } = await params;
  return handleOwnerPreview(token);
}
