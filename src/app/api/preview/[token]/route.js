import { handleOwnerPreview } from "@/lib/server/user-api/public-runtime";

// Owner's private draft preview (User Backend PRD §11). Links come from POST /api/user/invitations/[id]/preview-link.
export async function GET(_request, { params }) {
  const { token } = await params;
  return handleOwnerPreview(token);
}
