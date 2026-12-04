import { NextResponse } from "next/server";
import { adminAuth, isAdminCookie, requestOrigin } from "@/lib/server/admin-auth/client";

const headers={"Cache-Control":"private, no-store"};
export async function POST(request) {
  const origin=requestOrigin(request);
  if (request.headers.get("origin")!==origin) {
    return NextResponse.json({error:{code:"ORIGIN_DENIED",message:"Asal permintaan tidak diizinkan."}},{status:403,headers});
  }
  const remaining=request.cookies.getAll().filter(isAdminCookie);
  const response=new NextResponse(null,{status:204,headers});
  if (remaining.length) {
    try {
      const auth=adminAuth({getAll:()=>remaining,setAll:()=>{}},origin);
      await auth.auth.signOut({scope:"local"});
    } catch {}
    for (const {name} of remaining) response.cookies.set(name,"",{
      path:"/",maxAge:0,httpOnly:true,sameSite:"lax",secure:origin.startsWith("https://"),
    });
  }
  return response;
}
