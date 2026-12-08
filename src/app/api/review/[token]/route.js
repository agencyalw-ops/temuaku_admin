import { handleReviewPreview } from "@/lib/server/user-api/public-runtime";

// Review link of a WhatsApp order draft (Assisted Order PRD v1.4 §4), sent by an admin to the customer.
export async function GET(_request, { params }) {
  const { token } = await params;
  return handleReviewPreview(token);
}
