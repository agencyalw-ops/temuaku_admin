import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { ApiError, readJson } from "@/lib/server/admin-api/http.mjs";
import { adminAuth, isAdminCookie, requestOrigin } from "@/lib/server/admin-auth/client";
import { activeAdminProfile, authPool } from "@/lib/server/admin-auth/session";
import { clientAddress, createLoginLimiter } from "@/lib/server/admin-auth/limits.mjs";

const login = z.object({email:z.email(),password:z.string().min(1).max(1024)}).strict();
const limiter = createLoginLimiter(authPool);

const headers={"Cache-Control":"private, no-store"};
const problem=(status,code,message)=>NextResponse.json({error:{code,message}},{status,headers});

export async function POST(request) {
  const origin=requestOrigin(request);
  if (request.headers.get("origin")!==origin) return problem(403,"ORIGIN_DENIED","Asal permintaan tidak diizinkan.");
  try {
    const input=await readJson(request,login);
    if (!await limiter.admit(input.email,clientAddress(request))) return problem(429,"RATE_LIMITED","Terlalu banyak percobaan. Coba lagi nanti.");
    const pending=new Map();
    const client=adminAuth({
      getAll:()=>request.cookies.getAll().filter(isAdminCookie),
      setAll:changes=>changes.forEach(item=>pending.set(item.name,item)),
    },origin);
    const {data,error}=await client.auth.signInWithPassword(input);
    if (error) {
      if (error.status===429) return problem(429,"RATE_LIMITED","Terlalu banyak percobaan. Coba lagi nanti.");
      if (!error.status||error.status>=500) return problem(503,"AUTH_UNAVAILABLE","Autentikasi belum tersedia.");
      return problem(401,"INVALID_CREDENTIALS","Email atau kata sandi tidak valid.");
    }
    const profile=await activeAdminProfile(data.user);
    if (!profile) {
      await client.auth.signOut({scope:"local"}).catch(()=>{});
      return problem(403,"FORBIDDEN","Akun ini tidak memiliki akses Super Admin aktif.");
    }
    const response=NextResponse.json({data:profile},{headers});
    for (const {name,value,options} of pending.values()) response.cookies.set(name,value,options);
    await limiter.reset(input.email);
    return response;
  } catch(error) {
    if (error instanceof ZodError || error instanceof ApiError) return problem(400,"INVALID_INPUT","Periksa email dan kata sandi.");
    // Only the error type and a short message reach the server log (no credentials or request body).
    console.error("admin login unavailable",{name:error?.name,code:error?.code,message:String(error?.message??"").slice(0,200)});
    return problem(503,"AUTH_UNAVAILABLE","Autentikasi belum tersedia. Coba kembali.");
  }
}
