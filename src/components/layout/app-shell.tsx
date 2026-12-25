"use client";

import {
  Boxes,
  Building2,
  Calculator,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  FolderCog,
  IdCard,
  Handshake,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Ruler,
  Ship,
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
import { groupKey, shortcutKey, useKeyLevels } from "./nav-shortcuts";

/**
 * `group`: the dropdown it sits in (Sales: quoting and shipping to the client; Masters: the lists the
 * rest of the panel uses; Company settings: the company's own page and the pipe size chart).
 */
type NavItem = { href: string; label: string; icon: LucideIcon; group?: string };

/** The icon on each dropdown's heading. */
const GROUP_ICON: Record<string, LucideIcon> = { Sales: Handshake, Masters: FolderCog, "Company settings": Building2 };

const MAIN_NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  // Sales (the user, 2026-12-18): a dropdown with the quotations and the loadings.
  { href: "/quotations", label: "Quotations", icon: FileText, group: "Sales" },
  { href: "/loadings", label: "Loading", icon: Truck, group: "Sales" },
  // Masters (the user, 2026-12-18): a dropdown with the customers, the inventory and the shipping companies.
  { href: "/customers", label: "Customers", icon: Users, group: "Masters" },
  { href: "/inventory", label: "Inventory", icon: Boxes, group: "Masters" },
  { href: "/shipping-companies", label: "Shipping companies", icon: Ship, group: "Masters" },
  { href: "/calculator", label: "Calculator", icon: Calculator },
  // Company settings (the user, 2026-12-18): a dropdown with Company details (the company's page) and the pipe size chart.
  { href: "/settings", label: "Company details", icon: IdCard, group: "Company settings" },
  { href: "/sizes", label: "Pipe size chart", icon: Ruler, group: "Company settings" },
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

  // A dropdown's pages beside the strip of icons (the sidebar closed): which one, and where.
  const [flyout, setFlyout] = useState<{ group: string; top: number; left: number } | null>(null);

  // Close the mobile drawer (and a dropdown beside the strip) after navigating.
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
    setFlyout(null);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const isActive = (item: NavItem) => pathname === item.href || pathname.startsWith(`${item.href}/`);
  /*
   * One line lit at a time (the user, 2026-12-18: "just select one, not 2 at one time"): while the
   * sidebar has the keys, only the line they are on (it starts on the page you are on); otherwise
   * (the strip of icons) the page you are on.
   */
  const lit = (active: boolean) => active && keys.pointed == null;

  /*
   * The sidebar is open while it has the keys (the panel opens that way, and Esc from a page comes
   * back to it). Picking a page or working in one closes it to a strip of icons, which still open
   * their pages. Only its width moves (no transform), so the page's fixed loader and menus stay put.
   * The icons keep their place while it opens and closes; the names fade.
   */
  const collapsed = keys.level !== "nav";
  // The sidebar opened: no dropdown beside the strip any more.
  if (!collapsed && flyout) setFlyout(null);

  // The dropdown beside the strip closes on a click elsewhere, Esc, scrolling or resizing.
  useEffect(() => {
    if (!flyout) return;
    const close = () => setFlyout(null);
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest("[data-nav-popup]"))) close();
    };
    const onKey = (e: KeyboardEvent) => {
      // ↑ ↓ go over its pages, Enter opens the one chosen.
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const links = [...document.querySelectorAll<HTMLElement>('[data-nav-popup] [role="menuitem"]')];
        if (!links.length) return;
        e.preventDefault();
        const at = links.indexOf(document.activeElement as HTMLElement);
        const dir = e.key === "ArrowDown" ? 1 : -1;
        links[at < 0 ? (dir > 0 ? 0 : links.length - 1) : (at + dir + links.length) % links.length].focus();
        return;
      }
      if (e.key !== "Escape" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      close();
      document.querySelector<HTMLElement>(`[data-nav-popup-for="${CSS.escape(flyout.group)}"]`)?.focus();
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [flyout]);

  const renderLink = (item: NavItem, slim: boolean, inPopup = false) => {
    const current = isActive(item);
    const active = lit(current);
    const pointed = keys.pointed === item.href;
    const Icon = item.icon;
    return (
      <Link
        key={item.href}
        href={item.href}
        prefetch={!current && (warm === item.href || pointed) ? true : null}
        onMouseEnter={() => setWarm(item.href)}
        onTouchStart={() => setWarm(item.href)}
        onFocus={() => setWarm(item.href)}
        aria-current={current ? "page" : undefined}
        aria-keyshortcuts={shortcutKey(item.label)}
        role={inPopup ? "menuitem" : undefined}
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey) return;
          if (inPopup) setFlyout(null);
          setOpen(false);
          keys.pick(item.href);
        }}
        aria-label={slim ? item.label : undefined}
        title={slim ? item.label : undefined}
        className={cn(
          "group relative flex items-center gap-3 overflow-hidden rounded-lg px-[15px] py-2 text-sm font-medium whitespace-nowrap transition-colors",
          active ? "bg-white/10 text-white" : "text-brand-100/70 hover:bg-white/5 hover:text-white",
          pointed && "bg-white/15 text-white ring-1 ring-brand-300/60 ring-inset",
          inPopup && "focus:bg-white/15 focus:text-white focus:ring-1 focus:ring-brand-300/60 focus:outline-none focus:ring-inset",
        )}
      >
        {active ? <span className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full bg-brand-400" /> : null}
        <Icon className={cn("size-4.5 shrink-0", active ? "text-brand-300" : "text-brand-200/60 group-hover:text-brand-200")} />
        <span className={cn("truncate transition-opacity duration-200", slim && "opacity-0")}>{item.label}</span>
      </Link>
    );
  };

  /**
   * A dropdown of pages (Sales, Masters, Company settings): its heading opens and closes it. Untouched,
   * it is open while one of its pages is. On the strip of icons (the sidebar closed) it is one icon,
   * as the sidebar's own line, lit while one of its pages is open; a click shows its pages in a small
   * menu beside the strip (the page does not move).
   */
  const renderGroup = (group: string, members: NavItem[], slim: boolean) => {
    const hasActive = lit(members.some(isActive));
    if (slim) {
      const Icon = GROUP_ICON[group] ?? FolderCog;
      const shownHere = flyout?.group === group;
      return [
        <button
          key={`${group}-group`}
          type="button"
          data-nav-popup
          data-nav-popup-for={group}
          aria-label={group}
          title={group}
          aria-haspopup="menu"
          aria-expanded={shownHere}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const keyboard = e.detail === 0;
            // Level with the icon, kept inside the window near its bottom.
            const height = 44 + members.length * 38;
            const top = Math.max(8, Math.min(r.top - 6, window.innerHeight - height - 8));
            const edge = e.currentTarget.closest("aside")?.getBoundingClientRect().right ?? r.right;
            setFlyout((f) => (f?.group === group ? null : { group, top, left: edge + 8 }));
            // Opened from the keyboard: the keys go to its first page.
            if (keyboard) requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-nav-popup] [role="menuitem"]')?.focus());
          }}
          className={cn(
            "group relative flex w-full items-center gap-3 overflow-hidden rounded-lg px-[15px] py-2 text-sm font-medium whitespace-nowrap transition-colors",
            hasActive || shownHere ? "bg-white/10 text-white" : "text-brand-100/70 hover:bg-white/5 hover:text-white",
          )}
        >
          {hasActive ? <span className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full bg-brand-400" /> : null}
          <Icon className={cn("size-4.5 shrink-0", hasActive || shownHere ? "text-brand-300" : "text-brand-200/60 group-hover:text-brand-200")} />
          <span className="truncate opacity-0">{group}</span>
        </button>,
      ];
    }
    const pointedIn = members.some((m) => keys.pointed === m.href);
    const pointedHead = keys.pointed === groupKey(group);
    // Open or closed by a click or by the keys (S opens Sales ...); untouched, open while one of its pages is.
    const shown = keys.isGroupOpen(group);
    const Icon = GROUP_ICON[group] ?? FolderCog;
    const id = `nav-group-${group.toLowerCase().replace(/\W+/g, "-")}`;
    return [
      <div key={`${group}-group`}>
        <button
          type="button"
          onClick={() => keys.toggleGroup(group)}
          aria-expanded={shown}
          aria-controls={id}
          aria-keyshortcuts={shortcutKey(group)}
          className={cn(
            "group flex w-full items-center gap-3 overflow-hidden rounded-lg px-[15px] py-2 text-sm font-medium whitespace-nowrap transition-colors",
            hasActive && !shown ? "bg-white/10 text-white" : "text-brand-100/70 hover:bg-white/5 hover:text-white",
            // Closed with the keys on a page inside: the heading shows where they are.
            (pointedHead || (pointedIn && !shown)) && "bg-white/15 text-white ring-1 ring-brand-300/60 ring-inset",
          )}
        >
          <Icon className={cn("size-4.5 shrink-0", hasActive ? "text-brand-300" : "text-brand-200/60 group-hover:text-brand-200")} />
          <span className="flex-1 truncate text-left">{group}</span>
          <ChevronDown className={cn("size-4 shrink-0 text-brand-200/60 transition-transform duration-200", shown && "rotate-180")} />
        </button>
        <div id={id} inert={!shown} className={cn("grid transition-[grid-template-rows] duration-200", shown ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
          <div className="overflow-hidden">
            <div className="mt-1 ml-[23px] space-y-1 border-l border-white/10 pl-2">{members.map((m) => renderLink(m, false))}</div>
          </div>
        </div>
      </div>,
    ];
  };

  const renderNav = (items: NavItem[], slim: boolean) => {
    const out: ReactNode[] = [];
    for (let i = 0; i < items.length; ) {
      const group = items[i].group;
      if (!group) {
        out.push(renderLink(items[i], slim));
        i++;
        continue;
      }
      let j = i;
      while (j < items.length && items[j].group === group) j++;
      out.push(...renderGroup(group, items.slice(i, j), slim));
      i = j;
    }
    return out;
  };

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
      {slim && flyout ? (
        // Fixed to the window (the sidebar has no transform), so the strip's narrow width does not cut it.
        <div
          role="menu"
          aria-label={flyout.group}
          data-nav-popup
          style={{ top: flyout.top, left: flyout.left }}
          className="fixed z-50 w-56 animate-scale-in rounded-xl border border-white/10 bg-brand-950 p-1.5 text-white shadow-pop"
        >
          <p className="px-3 pt-1.5 pb-1.5 text-[11px] font-semibold tracking-wider text-brand-200/50 uppercase">{flyout.group}</p>
          <div className="space-y-0.5">{MAIN_NAV.filter((i) => i.group === flyout.group).map((m) => renderLink(m, false, true))}</div>
        </div>
      ) : null}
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
