"use client";

import { ActionLink, Button, Empty } from "@/components/admin/ui";

export default function AdminError({ reset }) {
  return <Empty title="Halaman admin belum dapat dibuka"><p>Coba muat kembali halaman ini.</p><div className="ta-page-actions">
    <Button variant="primary" onClick={reset}>Muat ulang</Button><ActionLink href="/admin">Ke dashboard</ActionLink>
  </div></Empty>;
}
