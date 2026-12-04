import { handleAdmin } from "@/lib/server/admin-api/runtime";

export async function GET(request, { params }) {
  const { id } = await params;
  return handleAdmin(request,["template-versions",id,"preview"],true);
}
