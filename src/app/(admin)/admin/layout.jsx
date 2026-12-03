import { AdminShell } from "@/components/admin/shell";

export const metadata = { title: { default: "Dashboard Admin", template: "%s · Admin Temuaku" }, robots: { index: false, follow: false } };

export default function AdminLayout({ children }) {
  return <AdminShell>{children}</AdminShell>;
}
