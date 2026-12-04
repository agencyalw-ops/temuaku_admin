import { NextResponse } from "next/server";
import { adminAuth, isAdminCookie, requestOrigin } from "@/lib/server/admin-auth/client";

export async function proxy(request) {
  // Without any session cookie an admin page can never render: answer with a real redirect before streaming.
  // Pages and APIs still verify the session and SUPER_ADMIN profile themselves when a cookie is present.
  if (request.nextUrl.pathname.startsWith("/admin") && !request.cookies.getAll().some(isAdminCookie)) {
    const response = NextResponse.redirect(new URL("/login", requestOrigin(request)), 307);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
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
