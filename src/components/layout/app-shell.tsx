"use client";

import {
  Boxes,
  Building2,
  Calculator,
  FileSpreadsheet,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Ruler,
  Truck,
  UserCircle,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { signOut } from "@/app/login/actions";
import { cn } from "@/lib/cn";
import { shortcutKey, useKeyLevels } from "./nav-shortcuts";

type NavItem = { href: string; label: string; icon: LucideIcon };

const MAIN_NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/quotations", label: "Quotations", icon: FileText },
  { href: "/loadings", label: "Loading", icon: Truck },
  { href: "/customers", label: "Customers", icon: Users },
  { href: "/inventory", label: "Inventory", icon: Boxes },
  { href: "/sizes", label: "Pipe size chart", icon: Ruler },
  { href: "/calculator", label: "Calculator", icon: Calculator },
  { href: "/settings", label: "Company settings", icon: Building2 },
];

type ShellUser = { name: string; email: string };

export function AppShell({ user, companyName, children }: { user: ShellUser; companyName: string; children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // The keyboard levels: sidebar (first), page, Excel sheets, cells; Esc steps out one level.
  const keys = useKeyLevels(MAIN_NAV);
  // The page a sidebar link was pointed at (mouse, touch or Tab): its data is fetched in full ahead
  // of the click, so the page opens at once (production only; Next skips prefetching in dev).
  const [warm, setWarm] = useState<string | null>(null);

  // Close the mobile drawer after navigating.
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const isActive = (item: NavItem) => pathname === item.href || pathname.startsWith(`${item.href}/`);

  /*
   * The sidebar is open while it has the keys (the panel opens that way, and Esc from a page comes
   * back to it). Picking a page or working in one closes it to a strip of icons, which still open
   * their pages. Only its width moves (no transform), so the page's fixed loader and menus stay put.
   * The icons keep their place while it opens and closes; the names fade.
   */
  const collapsed = keys.level !== "nav";

  const renderNav = (items: NavItem[], slim: boolean) =>
    items.map((item) => {
        const active = isActive(item);
        const pointed = keys.pointed === item.href;
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={!active && (warm === item.href || pointed) ? true : null}
            onMouseEnter={() => setWarm(item.href)}
            onTouchStart={() => setWarm(item.href)}
            onFocus={() => setWarm(item.href)}
            aria-current={active ? "page" : undefined}
            aria-keyshortcuts={shortcutKey(item.label)}
            aria-label={slim ? item.label : undefined}
            title={slim ? item.label : undefined}
            className={cn(
              "group relative flex items-center gap-3 overflow-hidden rounded-lg px-[15px] py-2 text-sm font-medium whitespace-nowrap transition-colors",
              active ? "bg-white/10 text-white" : "text-brand-100/70 hover:bg-white/5 hover:text-white",
              pointed && "bg-white/15 text-white ring-1 ring-brand-300/60 ring-inset",
            )}
          >
            {active ? <span className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full bg-brand-400" /> : null}
            <Icon className={cn("size-4.5 shrink-0", active ? "text-brand-300" : "text-brand-200/60 group-hover:text-brand-200")} />
            <span className={cn("truncate transition-opacity duration-200", slim && "opacity-0")}>{item.label}</span>
          </Link>
        );
      });

  const initials = (user.name || user.email)
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join("");

  /** The sidebar; `slim` = the strip of icons. `toggle`: its open / close buttons (not in the phone drawer). */
  const renderSidebar = (slim: boolean, toggle: boolean) => (
    <div className="flex h-full flex-col bg-brand-950 text-white">
      <div className="flex h-16 shrink-0 items-center gap-3 px-[18px]">
        {slim && toggle ? (
          // On the strip the logo opens the sidebar (it turns into the open icon under the mouse).
          <button
            type="button"
            onClick={keys.openNav}
            aria-label="Open sidebar"
            title="Open sidebar"
            className="group/logo relative grid size-9 shrink-0 place-items-center rounded-xl bg-brand-600 shadow-lg shadow-brand-900/50 transition-colors hover:bg-brand-500"
          >
            <FileSpreadsheet className="size-4.5 transition-opacity duration-150 group-hover/logo:opacity-0" />
            <PanelLeftOpen className="absolute size-4.5 opacity-0 transition-opacity duration-150 group-hover/logo:opacity-100" />
          </button>
        ) : (
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-600 shadow-lg shadow-brand-900/50">
            <FileSpreadsheet className="size-4.5" />
          </span>
        )}
        <div className={cn("min-w-0 flex-1 transition-opacity duration-200", slim && "pointer-events-none opacity-0")}>
          <p className="truncate text-sm font-semibold whitespace-nowrap">Quotation Panel</p>
          <p className="truncate text-[11px] whitespace-nowrap text-brand-200/60">{companyName}</p>
        </div>
        {toggle && !slim ? (
          <button
            type="button"
            onClick={keys.closeNav}
            aria-label="Close sidebar"
            title="Close sidebar"
            className="-mr-1.5 grid size-8 shrink-0 place-items-center rounded-lg text-brand-200/70 transition-colors hover:bg-white/10 hover:text-white"
          >
            <PanelLeftClose className="size-4.5" />
          </button>
        ) : null}
      </div>
      <nav className="scroll-thin flex-1 overflow-x-hidden overflow-y-auto px-3 py-4" aria-label="Main">
        <div className="space-y-1">{renderNav(MAIN_NAV, slim)}</div>
      </nav>
      <div className="border-t border-white/10 p-3">
        <Link
          href="/account"
          aria-label={slim ? "My account" : undefined}
          title={slim ? user.name || user.email : undefined}
          className="flex items-center gap-3 overflow-hidden rounded-lg px-1.5 py-2 hover:bg-white/5"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-700 text-xs font-semibold ring-2 ring-brand-500/40">
            {initials || <UserCircle className="size-4" />}
          </span>
          <div className={cn("min-w-0 flex-1 whitespace-nowrap transition-opacity duration-200", slim && "opacity-0")}>
            <p className="truncate text-sm font-medium">{user.name || user.email}</p>
            {user.name ? <p className="truncate text-[11px] text-brand-200/60">{user.email}</p> : null}
          </div>
        </Link>
        <form action={signOut}>
          <button
            type="submit"
            aria-label={slim ? "Sign out" : undefined}
            title={slim ? "Sign out" : undefined}
            className="mt-1 flex w-full items-center gap-3 overflow-hidden rounded-lg px-4 py-2 text-sm whitespace-nowrap text-brand-100/70 transition-colors hover:bg-white/5 hover:text-white"
          >
            <LogOut className="size-4 shrink-0" />
            <span className={cn("transition-opacity duration-200", slim && "opacity-0")}>Sign out</span>
          </button>
        </form>
      </div>
    </div>
  );

  return (
    <div className={cn("min-h-dvh", collapsed ? "lg:pl-[4.5rem]" : "lg:pl-64")} data-keys={keys.level}>
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-30 hidden overflow-hidden shadow-xl shadow-brand-950/10 transition-[width] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] lg:block",
          collapsed ? "w-[4.5rem]" : "w-64",
        )}
        data-key-zone="nav"
      >
        {renderSidebar(collapsed, true)}
      </aside>

      {/* Mobile top bar + drawer */}
      <div className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur lg:hidden no-print">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="grid size-9 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
          aria-label="Open menu"
        >
          <Menu className="size-5" />
        </button>
        <span className="text-sm font-semibold">Quotation Panel</span>
      </div>
      {open ? (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="absolute inset-0 animate-fade-in bg-slate-900/50" onClick={() => setOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw] animate-slide-in-right shadow-2xl" data-key-zone="nav">
            {renderSidebar(false, false)}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="absolute top-3.5 right-3 grid size-9 place-items-center rounded-lg text-brand-100 hover:bg-white/10"
              aria-label="Close menu"
            >
              <X className="size-5" />
            </button>
          </div>
        </div>
      ) : null}

      <main className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8" data-key-zone="page">
        {children}
      </main>
    </div>
  );
}
