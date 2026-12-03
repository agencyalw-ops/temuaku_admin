"use client";

import Link from "next/link";
import NextImage from "next/image";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell, ChartNoAxesCombined, ChevronDown, ChevronRight, CreditCard, Database, Image, LayoutDashboard, ListChecks,
  LogOut, Mail, Menu, Moon, Package, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, RotateCcw,
  Settings, ShoppingBag, Sun, Tags, TicketPercent, UserRound, UsersRound, X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { adminGroups, adminHref, adminNav, screenTitle, userSiteUrl } from "@/lib/admin/config";
import { useBrowserStorage } from "@/lib/admin/browser-storage";
import { resolveAdminMedia } from "@/lib/admin/media";
import { useAdminData } from "@/lib/admin/state";
import { remainingDays } from "@/lib/admin/service";
import { ActionLink, Button, IconButton } from "./ui";
import { ConfirmDialog, FeedbackProvider, Modal, SearchInput } from "./interactions";

const icons = { ChartNoAxesCombined, CreditCard, Database, Image, LayoutDashboard, ListChecks,
  Mail, Package, PanelsTopLeft, RotateCcw, Settings, ShoppingBag, Tags, TicketPercent, UsersRound };
const defaults = { compact: false, dark: false };
const signedIn = { enabled: true };

function Logo({ logo }) {
  const source = resolveAdminMedia(logo);
  const image = source?.startsWith("data:image/") || /^\/(?!\/)/.test(source ?? "");
  return <Link href="/admin" className="ta-brand" aria-label="Temuaku Admin">
    {image ? <NextImage className="ta-brand-image" src={source} alt="" width={102} height={30} unoptimized /> : <span className="ta-brand-full">temuaku<span>.com</span></span>}
    <span className="ta-brand-short">t<span>.</span></span>
  </Link>;
}

export function AdminSidebar({ active, admin, logo, close, logout, toggle, compact, mobile = false }) {
  return <div className={"ta-sidebar" + (mobile ? " ta-sidebar-mobile" : "")}>
    <div className="ta-sidebar-brand"><Logo logo={logo} />
      {mobile ? <IconButton aria-label="Tutup navigasi" onClick={close}><X size={19} /></IconButton>
        : <IconButton aria-label={compact ? "Perluas sidebar" : "Ringkas sidebar"} aria-expanded={!compact} onClick={toggle}>
          {compact ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
        </IconButton>}
    </div>
    <span className="ta-sidebar-label">Super Admin</span>
    <nav aria-label="Navigasi admin" className="ta-sidebar-nav">
      {adminGroups.map(({ title, items }) => <div key={title} className="ta-nav-group"><p>{title}</p>
        {items.map(([path, label, icon]) => {
          const Icon = icons[icon];
          return <Link key={path} href={adminHref(path)} aria-label={label} title={label} aria-current={path === active ? "page" : undefined} onClick={close}>
            <Icon size={17} strokeWidth={1.85} aria-hidden="true" /><span>{label}</span>
          </Link>;
        })}
      </div>)}
    </nav>
    <div className="ta-sidebar-footer"><span className="ta-avatar"><UserRound size={17} aria-hidden="true" /></span><div><strong>{admin}</strong><small>Akun simulasi</small></div>
      <IconButton aria-label="Keluar dari demo" onClick={logout}><LogOut size={17} /></IconButton>
    </div>
  </div>;
}

function GlobalSearch({ data }) {
  const router = useRouter();
  const field = useRef(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const needle = query.trim().toLowerCase();
  const entries = [
    ...adminNav.map(([slug, name]) => ({ title: name, note: "Halaman admin", href: adminHref(slug) })),
    ...data.templates.map(({ id, name }) => ({ title: name, note: "Template", href: adminHref("templates", id) })),
    ...data.orders.map(({ id }) => ({ title: id, note: "Pesanan", href: adminHref("orders", id) })),
    ...data.customers.map(({ id, name, email }) => ({ title: name, note: email, href: adminHref("customers", id) })),
  ];
  const results = needle ? entries.filter(({ title, note }) => (title + " " + note).toLowerCase().includes(needle)).slice(0, 7) : [];

  useEffect(() => {
    function shortcut(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); field.current?.querySelector("input").focus(); }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  function finish() { setQuery(""); setFocused(false); }

  return <form className="ta-global-search" role="search" ref={field}
    onFocus={() => setFocused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
    onKeyDown={(event) => { if (event.key === "Escape") { setFocused(false); field.current.querySelector("input").blur(); } }}
    onSubmit={(event) => { event.preventDefault(); if (results[0]) { router.push(results[0].href); finish(); } }}>
    <SearchInput label="Pencarian global admin" placeholder="Cari data, pesanan, atau pelanggan…" value={query} onChange={setQuery} />
    {!query && <kbd>Ctrl K</kbd>}
    {focused && needle && <div className="ta-search-results">
      {results.length ? results.map((item) => <Link href={item.href} key={item.href} onClick={finish}><strong>{item.title}</strong><small>{item.note}</small></Link>)
        : <p role="status">Tidak ada data yang cocok.</p>}
    </div>}
  </form>;
}

export function AdminTopbar({ active, data, dark, changeTheme, openMenu, logout }) {
  const pending = data.settings.refundAlerts ? data.refunds.filter(({ status }) => status === "requested").length : 0;
  const alerts = data.settings.paymentAlerts ? data.payments.filter(({ status }) => status === "failed").length : 0;
  const expiry = data.settings.expiryAlerts ? data.invitations.filter((item) => item.status === "active" && remainingDays(item) <= 7).length : 0;
  const cleanup = data.settings.storageAlerts ? data.cleanup.filter(({ status }) => status === "failed").length : 0;
  const [popover, setPopover] = useState("");
  const activeName = screenTitle(active) ?? "Dashboard";

  return <header className="ta-topbar">
    <IconButton className="ta-mobile-toggle" aria-label="Buka navigasi" onClick={openMenu}><Menu size={23} /></IconButton>
    <nav className="ta-breadcrumb" aria-label="Breadcrumb"><Link href="/admin">Admin</Link><ChevronRight size={14} aria-hidden="true" /><span>{activeName}</span></nav>
    <GlobalSearch data={data} />
    <div className="ta-top-actions" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPopover(""); }}
      onKeyDown={(event) => { if (event.key === "Escape") setPopover(""); }}>
      <IconButton aria-label={dark ? "Pakai tema terang" : "Pakai tema gelap"} aria-pressed={dark} onClick={changeTheme}>{dark ? <Sun size={19} /> : <Moon size={18} />}</IconButton>
      <div className="ta-popover-wrap">
        <IconButton aria-label="Notifikasi" aria-expanded={popover === "alerts"} onClick={() => setPopover(popover === "alerts" ? "" : "alerts")}><Bell size={19} />{!!(pending + alerts + expiry + cleanup) && <i className="ta-notice-dot" />}</IconButton>
        {popover === "alerts" && <div className="ta-popover"><strong>Notifikasi simulasi</strong>
          {pending > 0 && <Link href="/admin/refunds" onClick={() => setPopover("")}>{pending} refund menunggu pemeriksaan</Link>}
          {alerts > 0 && <Link href="/admin/payments" onClick={() => setPopover("")}>{alerts} pembayaran gagal</Link>}
          {expiry > 0 && <Link href="/admin/invitations" onClick={() => setPopover("")}>{expiry} undangan segera kedaluwarsa</Link>}
          {cleanup > 0 && <Link href="/admin/storage" onClick={() => setPopover("")}>{cleanup} pembersihan gagal</Link>}
          {!(pending + alerts + expiry + cleanup) && <p className="ta-muted">Tidak ada notifikasi aktif.</p>}
        </div>}
      </div>
      <div className="ta-popover-wrap">
        <Button variant="ghost" className="ta-profile" aria-label="Menu profil admin" aria-expanded={popover === "profile"} onClick={() => setPopover(popover === "profile" ? "" : "profile")}>
          <span className="ta-avatar"><UserRound size={16} /></span><strong>{data.settings.admin}</strong><ChevronDown size={14} />
        </Button>
        {popover === "profile" && <div className="ta-popover">
          <strong>{data.settings.admin}</strong><Link href="/admin/settings" onClick={() => setPopover("")}>Pengaturan profil</Link>
          <Link href={userSiteUrl} onClick={() => setPopover("")}>Buka situs Temuaku</Link>
          <button type="button" onClick={() => { setPopover(""); logout(); }}>Keluar dari demo</button>
        </div>}
      </div>
    </div>
  </header>;
}

export function AdminShell({ children }) {
  const pathname = usePathname();
  const active = pathname.split("/")[2] ?? "";
  const [preferences, update] = useBrowserStorage("temuaku:admin:preferences", defaults);
  const [session, setSession] = useBrowserStorage("temuaku:admin:session", signedIn);
  const [drawer, setDrawer] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { data } = useAdminData();
  const openLogout = () => { setDrawer(false); setConfirm(true); };
  const sidebar = { active, admin: data.settings.admin, logo: data.settings.logo, compact: preferences.compact, logout: openLogout,
    toggle: () => update((previous) => ({ ...previous, compact: !previous.compact })) };

  return <div className="ta-root" data-theme={preferences.dark ? "dark" : "light"} data-compact={preferences.compact}>
    <div id="ta-portals" />
    <FeedbackProvider>
      {session.enabled ? <>
        <a className="skip-link" href="#ta-main">Lewati ke konten admin</a>
        <aside className="ta-desktop-nav"><AdminSidebar {...sidebar} /></aside>
        <div className="ta-workspace">
          <AdminTopbar key={pathname} active={active} data={data} dark={preferences.dark} changeTheme={() => update((previous) => ({ ...previous, dark: !previous.dark }))}
            openMenu={() => setDrawer(true)} logout={openLogout} />
          <main id="ta-main" className="ta-main">{children}</main>
        </div>
        <Modal open={drawer} onChange={setDrawer} title="Navigasi admin" drawer>
          <AdminSidebar {...sidebar} compact={false} close={() => setDrawer(false)} mobile />
        </Modal>
        <ConfirmDialog open={confirm} onChange={setConfirm} title="Keluar dari sesi demo?" reasonRequired={false} action="Keluar dari demo"
          onConfirm={() => { if (!setSession(() => ({ enabled: false }))) return "Sesi demo tidak dapat ditutup."; setConfirm(false); }} />
      </> : <main className="ta-session"><Logo /><h1>Sesi demo sudah berakhir</h1><div><Button variant="primary" onClick={() => setSession(() => signedIn)}>Buka kembali demo</Button><ActionLink href={userSiteUrl}>Kembali ke situs</ActionLink></div></main>}
    </FeedbackProvider>
  </div>;
}
