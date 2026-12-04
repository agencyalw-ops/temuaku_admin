import { handleWebhook } from "@/lib/server/user-api";

// Midtrans HTTP notification URL (Dashboard → Settings → Payment → Notification URL).
export async function POST(request) {
  return handleWebhook(request, ["midtrans"]);
}
