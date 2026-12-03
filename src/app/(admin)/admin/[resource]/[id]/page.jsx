import { Suspense } from "react";
import { notFound } from "next/navigation";
import { RecordDetail } from "@/components/admin/detail";
import { ResourcePage } from "@/components/admin/management";
import { resourceConfig, resourceDetails } from "@/components/admin/resource-config";
import { TemplateWizard } from "@/components/admin/template-wizard";
import { Loading } from "@/components/admin/ui";
import { adminSeed } from "@/lib/admin/data";
import { inventoryFor } from "@/lib/admin/service";

export function generateStaticParams() {
  return resourceDetails.map((resource) => ({ resource, id: inventoryFor(adminSeed, resource)[0].id }));
}

async function Detail({ params }) {
  const { resource, id } = await params;
  if (!resourceDetails.includes(resource)) notFound();
  if (id === "create") {
    if (resource === "templates") return <TemplateWizard />;
    if (resourceConfig[resource]?.singular) return <ResourcePage section={resource} startCreate />;
    notFound();
  }
  return <RecordDetail section={resource} id={id} />;
}

export default function AdminRecordPage({ params }) {
  return <Suspense fallback={<Loading />}><Detail params={params} /></Suspense>;
}
