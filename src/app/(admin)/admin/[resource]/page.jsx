import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ContentPage } from "@/components/admin/content";
import { ResourcePage } from "@/components/admin/management";
import { ReportsPage } from "@/components/admin/reports";
import { LiveProducts, LiveTemplates } from "@/components/admin/live/products";
import { LiveAudit, LiveSettings, LiveStorage, Simulation } from "@/components/admin/live/operations";
import { LiveVouchers } from "@/components/admin/live/vouchers";
import { LiveCustomers, LiveInvitations, LiveOrders, LivePayments, LiveRefunds } from "@/components/admin/live/business";
import { LiveManualOrders } from "@/components/admin/live/manual-orders";
import { LivePhotoFolders } from "@/components/admin/live/photo-folders";
import { Loading } from "@/components/admin/ui";
import { adminNav, screenTitle } from "@/lib/admin/config";
import { requireAdminPage } from "@/lib/server/admin-auth/session";

const sections = { audit:LiveAudit, "audit-logs":LiveAudit, content:ContentPage, settings:LiveSettings, storage:LiveStorage, templates:LiveTemplates, vouchers:LiveVouchers,
  orders:LiveOrders, payments:LivePayments, invitations:LiveInvitations, refunds:LiveRefunds, customers:LiveCustomers, "manual-orders":LiveManualOrders, "photo-folders":LivePhotoFolders };

export function generateStaticParams() {
  return adminNav.filter(([slug]) => slug).map(([resource]) => ({ resource }));
}

export async function generateMetadata({ params }) {
  const title = screenTitle((await params).resource);
  return title ? { title } : {};
}

async function Section({ params }) {
  const { resource } = await params;
  const profile = await requireAdminPage();
  if (!resource || !screenTitle(resource)) notFound();
  const Page = sections[resource];
  if (Page) return <Page profile={profile}/>;
  if (resource==="categories"||resource==="bundles") return <LiveProducts kind={resource}/>;
  return <Simulation>{resource==="reports" ? <ReportsPage/> : <ResourcePage section={resource}/>}</Simulation>;
}

export default function AdminSectionPage({ params }) {
  return <Suspense fallback={<Loading />}><Section params={params} /></Suspense>;
}
