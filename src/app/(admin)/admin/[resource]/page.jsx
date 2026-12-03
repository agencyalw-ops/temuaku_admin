import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ContentPage } from "@/components/admin/content";
import { ResourcePage } from "@/components/admin/management";
import { ReportsPage } from "@/components/admin/reports";
import { SettingsPage } from "@/components/admin/settings";
import { StoragePage } from "@/components/admin/storage";
import { Loading } from "@/components/admin/ui";
import { adminNav, screenTitle } from "@/lib/admin/config";

const sections = { content: ContentPage, reports: ReportsPage, settings: SettingsPage, storage: StoragePage };

export function generateStaticParams() {
  return adminNav.filter(([slug]) => slug).map(([resource]) => ({ resource }));
}

export async function generateMetadata({ params }) {
  const title = screenTitle((await params).resource);
  return title ? { title } : {};
}

async function Section({ params }) {
  const { resource } = await params;
  if (!resource || !screenTitle(resource)) notFound();
  const Page = sections[resource];
  return Page ? <Page /> : <ResourcePage section={resource} />;
}

export default function AdminSectionPage({ params }) {
  return <Suspense fallback={<Loading />}><Section params={params} /></Suspense>;
}
