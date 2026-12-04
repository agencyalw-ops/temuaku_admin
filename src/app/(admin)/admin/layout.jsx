import { Suspense } from "react";
import { AdminShell } from "@/components/admin/shell";
import { Loading } from "@/components/admin/ui";
import { requireAdminPage } from "@/lib/server/admin-auth/session";

export const metadata = { title: { default: "Dashboard Admin", template: "%s · Admin Temuaku" }, robots: { index: false, follow: false } };

async function AuthenticatedShell({ children }) {
  const profile = await requireAdminPage();
  return <AdminShell profile={profile}>{children}</AdminShell>;
}

export default function AdminLayout({ children }) {
  return <Suspense fallback={<Loading />}><AuthenticatedShell>{children}</AuthenticatedShell></Suspense>;
}
