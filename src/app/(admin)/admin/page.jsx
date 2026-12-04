import { Suspense } from "react";
import { LiveDashboard } from "@/components/admin/live/dashboard";
import { Loading } from "@/components/admin/ui";
import { requireAdminPage } from "@/lib/server/admin-auth/session";

async function Dashboard() {
  await requireAdminPage();
  return <LiveDashboard />;
}

export default function AdminHome() {
  return <Suspense fallback={<Loading />}><Dashboard /></Suspense>;
}
