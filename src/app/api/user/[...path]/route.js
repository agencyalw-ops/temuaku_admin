import { handleUser } from "@/lib/server/user-api";

async function dispatch(request, { params }) {
  const { path } = await params;
  return handleUser(request, path);
}

export { dispatch as GET, dispatch as POST, dispatch as PATCH, dispatch as DELETE, dispatch as OPTIONS };
