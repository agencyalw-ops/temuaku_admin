import { Suspense } from "react";
import { notFound } from "next/navigation";
import { RecordDetail } from "@/components/admin/detail";
import { ResourcePage } from "@/components/admin/management";
import { resourceConfig, resourceDetails } from "@/components/admin/resource-config";
import { LiveTemplateDetail } from "@/components/admin/live/template-detail";
import { LiveTemplateWizard } from "@/components/admin/live/wizard";
import { LiveProducts } from "@/components/admin/live/products";
import { Simulation } from "@/components/admin/live/operations";
import { LiveVoucherDetail, LiveVouchers } from "@/components/admin/live/vouchers";
import { LiveCustomerDetail, LiveInvitationDetail, LiveOrderDetail, LiveRefundDetail } from "@/components/admin/live/business";
import { LiveManualOrderDetail } from "@/components/admin/live/manual-orders";
import { Loading } from "@/components/admin/ui";
import { adminSeed } from "@/lib/admin/data";
import { inventoryFor } from "@/lib/admin/service";
import { requireAdminPage } from "@/lib/server/admin-auth/session";

export function generateStaticParams() {
  return resourceDetails.map(resource=>({resource,id:resource==="templates"?"create":inventoryFor(adminSeed,resource)[0].id}));
}

async function Detail({ params }) {
  const { resource, id } = await params;
  const profile = await requireAdminPage();
  if (resource==="manual-orders") return <LiveManualOrderDetail id={id} profile={profile}/>;
  if (resource==="templates") return id==="create" ? <LiveTemplateWizard/> : <LiveTemplateDetail id={id}/>;
  if ((resource==="categories"||resource==="bundles")&&id==="create") return <LiveProducts kind={resource} startCreate/>;
  const business={orders:LiveOrderDetail,invitations:LiveInvitationDetail,refunds:LiveRefundDetail,customers:LiveCustomerDetail}[resource];
  if (business) { const Page=business; return <Page id={id}/>; }
  if (resource==="payments") notFound();
  if (resource==="vouchers") return id==="create" ? <LiveVouchers startCreate/> : <LiveVoucherDetail id={id}/>;
  if (!resourceDetails.includes(resource)) notFound();
  if (id==="create") {
    if (!resourceConfig[resource]?.singular) notFound();
    return <Simulation><ResourcePage section={resource} startCreate/></Simulation>;
  }
  return <Simulation><RecordDetail section={resource} id={id}/></Simulation>;
}

export default function AdminRecordPage({ params }) {
  return <Suspense fallback={<Loading />}><Detail params={params} /></Suspense>;
}
