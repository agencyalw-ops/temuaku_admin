import { NextResponse } from "next/server";
import { adminAuth, isAdminCookie, requestOrigin } from "@/lib/server/admin-auth/client";

export async function proxy(request) {
  let response = NextResponse.next({request});
  if (request.cookies.getAll().some(isAdminCookie) && !request.headers.has("authorization")) {
    const supabase = adminAuth({
      getAll:()=>request.cookies.getAll(),
      setAll(changes, cacheHeaders) {
        for (const {name,value} of changes) request.cookies.set(name,value);
        response = NextResponse.next({request});
        for (const {name,value,options} of changes) response.cookies.set(name,value,options);
        for (const [name,value] of Object.entries(cacheHeaders ?? {})) response.headers.set(name,value);
      },
    },requestOrigin(request));
    // The page or API verifies authorization independently after refresh.
    await supabase.auth.getClaims().catch(()=>{});
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = { matcher: ["/admin/:path*", "/api/admin/:path*"] };
