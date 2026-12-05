import { handleAdmin } from "@/lib/server/admin-api/runtime";

async function dispatch(request, { params }) {
  const { path } = await params;
  return handleAdmin(request,path);
}

export { dispatch as GET, dispatch as POST, dispatch as PATCH, dispatch as PUT, dispatch as DELETE };

// Publishing takes the catalog preview shot in after(), which shares this limit.
export const maxDuration = 60;
