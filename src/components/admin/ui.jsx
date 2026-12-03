import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, FolderOpen } from "lucide-react";
import { cva } from "class-variance-authority";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { TemplateArt } from "./template-art";
import { resolveAdminMedia } from "@/lib/admin/media";
import { statusInfo, adminHref } from "@/lib/admin/config";
import { dateTime } from "@/lib/admin/format";

export const cn = (...values) => twMerge(clsx(values));
const buttonVariants = cva("ta-btn", { variants: { variant: { primary: "ta-btn-primary", outline: "ta-btn-outline", ghost: "ta-btn-ghost", danger: "ta-btn-danger", accent: "ta-btn-accent" } }, defaultVariants: { variant: "outline" } });

export function Button({ variant, className, type = "button", ...props }) {
  return <button type={type} className={cn(buttonVariants({ variant }), className)} {...props} />;
}

export function ActionLink({ variant, className, ...props }) {
  return <Link className={cn(buttonVariants({ variant }), className)} {...props} />;
}

export function IconButton({ className, ...props }) {
  return <Button variant="ghost" className={cn("ta-icon", className)} {...props} />;
}

export function Badge({ tone = "gray", children }) {
  return <span className="ta-badge" data-tone={tone}>{children}</span>;
}

export function Status({ resource, status }) {
  const [label, tone] = statusInfo(resource, status);
  return <Badge tone={tone}>{label}</Badge>;
}

export function PageHeader({ title, description, children }) {
  return <header className="ta-page-header"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children && <div className="ta-page-actions">{children}</div>}</header>;
}

export function Panel({ title, description, actions, children, className }) {
  return (
    <section className={cn("ta-panel", className)}>
      {(title || actions) && <header className="ta-panel-header"><div>{title && <h2>{title}</h2>}{description && <p>{description}</p>}</div>{actions}</header>}
      {children}
    </section>
  );
}

export function StatCard({ label, value, icon: Icon, tone = "green", context, trend }) {
  return <article className="ta-stat" data-tone={tone}>
    <div className="ta-stat-icon">{Icon && <Icon size={19} strokeWidth={2} aria-hidden="true" />}</div>
    <div><p>{label}</p><strong>{value}</strong>{trend && <span className="ta-stat-trend">{trend}</span>}{context && <small>{context}</small>}</div>
  </article>;
}

export function RecordLink({ resource, id, children }) {
  return <Link className="ta-inline-link" href={adminHref(resource, id)}>{children ?? id}</Link>;
}

export function Empty({ title = "Tidak ada hasil", children }) {
  return <div className="ta-empty"><FolderOpen size={25} aria-hidden="true" /><strong>{title}</strong>{children}</div>;
}

export function Loading() {
  return <div className="ta-loading" role="status"><span className="sr-only">Memuat halaman admin…</span><div /><div /><div /></div>;
}

export function Artwork({ template, cover = false, className }) {
  if (!template) return null;
  return <div className={cn("ta-artwork", className)}>
    {template.thumbnail ? <Image src={resolveAdminMedia(template.thumbnail)} alt={"Sampul " + template.name} fill unoptimized sizes="(max-width: 767px) 45vw, 260px" /> : <TemplateArt template={template} cover={cover} />}
  </div>;
}

export function KeyValues({ items }) {
  return <dl className="ta-values">{items.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value ?? "—"}</dd></div>)}</dl>;
}

export function Timeline({ items }) {
  if (!items.length) return <Empty title="Belum ada aktivitas" />;
  return <ol className="ta-timeline">{items.map((item, index) => <li key={item.id ?? index}><strong>{item.label ?? item.action}</strong><span>{dateTime(item.date ?? item.time)}{item.actor && " · " + item.actor}</span>{item.reason && <p>{item.reason}</p>}</li>)}</ol>;
}

export function ViewAll({ href, children = "Lihat semua" }) {
  return <Link href={href} className="ta-inline-link ta-view-all">{children}<ArrowUpRight size={14} aria-hidden="true" /></Link>;
}
