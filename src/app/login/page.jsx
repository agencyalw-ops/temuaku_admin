import { Suspense } from "react";
import { redirect } from "next/navigation";
import { readAdminSession } from "@/lib/server/admin-auth/session";
import { LoginForm } from "@/components/admin/live/login-form";

export const metadata={title:"Masuk · Admin Temuaku",robots:{index:false,follow:false}};

async function Login() {
  if (await readAdminSession()) redirect("/admin");
  return <LoginForm />;
}

export default function LoginPage() {
  return <Suspense fallback={<p className="ta-session" role="status">Memuat…</p>}><Login /></Suspense>;
}
