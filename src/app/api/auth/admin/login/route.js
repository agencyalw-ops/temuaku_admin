import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { ApiError, readJson } from "@/lib/server/admin-api/http.mjs";
import { adminAuth, isAdminCookie, requestOrigin } from "@/lib/server/admin-auth/client";
import { activeAdminProfile } from "@/lib/server/admin-auth/session";

const login = z.object({email:z.email(),password:z.string().min(1).max(1024)}).strict();
const attempts = new Map();

function admit(identifier) {
  const now=Date.now();
  for (const [key,window] of attempts) if (window.until <= now) attempts.delete(key);
  if (!attempts.has(identifier) && attempts.size>=1500) return false;
  const window=attempts.get(identifier) ?? {used:0,until:now+15*60*1000};
  if (window.used>=8) return false;
  window.used++;
  attempts.set(identifier,window);
  return true;
}

const headers={"Cache-Control":"private, no-store"};
const problem=(status,code,message)=>NextResponse.json({error:{code,message}},{status,headers});

export async function POST(request) {
  const origin=requestOrigin(request);
  if (request.headers.get("origin")!==origin) return problem(403,"ORIGIN_DENIED","Asal permintaan tidak diizinkan.");
  try {
    const input=await readJson(request,login);
    if (!admit(input.email.toLowerCase())) return problem(429,"RATE_LIMITED","Terlalu banyak percobaan. Coba lagi nanti.");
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
    attempts.delete(input.email.toLowerCase());
    return response;
  } catch(error) {
    if (error instanceof ZodError || error instanceof ApiError) return problem(400,"INVALID_INPUT","Periksa email dan kata sandi.");
    return problem(503,"AUTH_UNAVAILABLE","Autentikasi belum tersedia. Coba kembali.");
  }
}
