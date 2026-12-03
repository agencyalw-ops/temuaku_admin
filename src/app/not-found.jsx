import { ActionLink } from "@/components/admin/ui";

export default function NotFound() {
  return (
    <div className="ta-root">
      <main className="ta-session">
        <span className="ta-brand">Temuaku Admin</span>
        <h1>Halaman tidak ditemukan</h1>
        <ActionLink href="/admin" variant="primary">Ke Dashboard Admin</ActionLink>
      </main>
    </div>
  );
}
