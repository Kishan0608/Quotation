"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** A sidebar page; `group` = the dropdown it sits in (Sales, Masters ...). */
export type ShortcutItem = { href: string; label: string; group?: string };

/**
 * Where the keys go, from the outside in (the user's levels):
 * - nav: the sidebar (when the panel opens): the first letter of what it shows opens it (a page, or a
 *   dropdown: then its pages' letters), ↑ ↓ → ← Enter too (see navLetter); Esc in a dropdown closes it;
 * - page: the page's own buttons (N = New, S = Save ...);
 * - sheet: an Excel's sheet tabs: Shift + a tab's first letter opens it, Enter goes into the cells;
 * - cell: the Excel's cells take every key (Shift+C types "C").
 * Esc steps out one level: cell → sheet → page → nav. ↑ ↓ right after picking a page in the sidebar
 * go on in the sidebar (the user, 2026-12-24), until the page is clicked or scrolled.
 */
export type KeyLevel = "nav" | "page" | "sheet" | "cell";

/** The key that opens a page: the first letter of its name (D = Dashboard, L = Loading ...). */
export const shortcutKey = (label: string) => label.trim().charAt(0).toUpperCase();

/**
 * The page a letter opens. Several pages starting with the same letter (Customers, Calculator,
 * Company details) take turns: pressing C again opens the next one, as in Windows menus.
 */
export function pageForKey(items: ShortcutItem[], key: string, pathname: string): string | null {
  const k = key.toUpperCase();
  const matches = items.filter((i) => shortcutKey(i.label) === k);
  if (!matches.length) return null;
  const here = matches.findIndex((i) => pathname === i.href || pathname.startsWith(`${i.href}/`));
  return matches[(here + 1) % matches.length].href;
}

// ---- the sidebar as a menu with dropdowns (the user, 2026-12-18)

/** The highlight's key for a dropdown's heading (a page's key is its href). */
export const groupKey = (group: string) => `group:${group}`;

/** A line of the sidebar: a page, or a dropdown's heading (depth 0), or a page inside an open dropdown (depth 1). */
export type NavEntry = { key: string; label: string; href?: string; group?: string; depth: 0 | 1 };

const pageEntry = (i: ShortcutItem): NavEntry => ({ key: i.href, label: i.label, href: i.href, group: i.group, depth: i.group ? 1 : 0 });

/** The sidebar's lines top down, as it shows them: each dropdown's heading, and its pages while it is open. */
export function navEntries(items: ShortcutItem[], isOpen: (group: string) => boolean): NavEntry[] {
  const out: NavEntry[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (!it.group) {
      out.push(pageEntry(it));
      continue;
    }
    if (seen.has(it.group)) continue;
    seen.add(it.group);
    out.push({ key: groupKey(it.group), label: it.group, group: it.group, depth: 0 });
    if (isOpen(it.group)) out.push(...items.filter((x) => x.group === it.group).map(pageEntry));
  }
  return out;
}

/** What a letter does in the sidebar: open a page, go into a dropdown, or move the highlight (several start with it). */
export type NavMove = { kind: "open"; href: string; group?: string } | { kind: "enter"; group: string } | { kind: "point"; key: string };

/**
 * A letter in the sidebar, as the menu shows it (the user, 2026-12-18: "first the first menu, then
 * the inner menu"): inside a dropdown, its pages first (Sales: Q = Quotations, L = Loading); then
 * the lines at the top (D = Dashboard, S = Sales, M = Masters, C = Calculator / Company settings);
 * then any page in a dropdown (P = Pipe size chart from anywhere). One match opens it (a dropdown:
 * goes into it); several take turns under the highlight, as in Windows menus.
 */
export function navLetter(items: ShortcutItem[], entries: NavEntry[], pointed: string | null, letter: string): NavMove | null {
  const k = letter.toUpperCase();
  const at = entries.find((e) => e.key === pointed) ?? (pointed ? items.filter((i) => i.href === pointed).map(pageEntry)[0] : undefined);
  const scope = at?.depth === 1 ? at.group : undefined;
  const tiers: NavEntry[][] = [scope ? items.filter((i) => i.group === scope).map(pageEntry) : [], entries.filter((e) => e.depth === 0), items.map(pageEntry)];
  for (const tier of tiers) {
    const matches = tier.filter((e) => shortcutKey(e.label) === k);
    if (!matches.length) continue;
    if (matches.length === 1) {
      const m = matches[0];
      return m.href ? { kind: "open", href: m.href, group: m.group } : { kind: "enter", group: m.group! };
    }
    const i = matches.findIndex((e) => e.key === pointed);
    return { kind: "point", key: matches[(i + 1) % matches.length].key };
  }
  return null;
}

/** Where ↑ / ↓ go from `pointed` over the lines shown (a page hidden in a closed dropdown counts as its heading). */
export function navStep(items: ShortcutItem[], entries: NavEntry[], pointed: string | null, dir: -1 | 1): string | null {
  if (!entries.length) return null;
  let i = entries.findIndex((e) => e.key === pointed);
  if (i < 0) {
    const g = items.find((x) => x.href === pointed)?.group;
    i = g ? entries.findIndex((e) => e.key === groupKey(g)) : -1;
  }
  if (i < 0) return entries[dir > 0 ? 0 : entries.length - 1].key;
  return entries[(i + dir + entries.length) % entries.length].key;
}

/**
 * The sheet tab a letter opens, after the open tab `active`: the next tab whose name starts with
 * it (P: Performa, then Packing List, then Performa again), or null when none does.
 */
export function sheetForKey(names: string[], active: number, key: string): number | null {
  const k = key.toUpperCase();
  const matches = names.map((n, i) => (shortcutKey(n) === k ? i : -1)).filter((i) => i >= 0);
  if (!matches.length) return null;
  const here = matches.indexOf(active);
  return matches[(here + 1) % matches.length];
}

/** The adjacent sheet tab (-1 = previous, 1 = next), wrapping at the ends. */
export function adjacentSheet(count: number, active: number, dir: -1 | 1): number | null {
  if (count <= 0) return null;
  const cur = active >= 0 && active < count ? active : 0;
  return (cur + dir + count) % count;
}

// ---- the page as it is on the screen
type Base = "nav" | "excel" | "page";

const CELLS = "[data-excel-cells]";
const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
const hasExcel = () => [...document.querySelectorAll("[data-excel-grid]")].some(visible);
/** Part of the sidebar that is on the screen (it is hidden on a phone). */
const inSidebar = (el: Element | null) => Boolean(el?.closest('[data-key-zone="nav"]'));
const sidebarShown = () => [...document.querySelectorAll('[data-key-zone="nav"]')].some(visible);
const inCells = () => Boolean(document.activeElement?.closest(CELLS));
const modalOpen = () => Boolean(document.querySelector('dialog[open], [aria-modal="true"], [role="dialog"]'));
/** An open menu or list (a right-click menu, a ribbon drop-down ...): it takes Esc and letters itself. */
const popupOpen = () => [...document.querySelectorAll('[role="menu"], [role="listbox"]')].some(visible);
const isTextBox = (t: HTMLElement) => t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
const isLetter = (e: KeyboardEvent) => e.key.length === 1 && /[a-z]/i.test(e.key);

/** The level the keys are at now (`base` = where they go when no cell has the focus). */
function levelNow(base: Base): KeyLevel {
  if (inCells()) return "cell";
  if (base === "nav") return "nav";
  return base === "excel" && hasExcel() ? "sheet" : "page";
}

/** A button of the page that a letter presses: any visible, enabled element marked data-shortcut="n". */
function pageButton(key: string): HTMLElement | null {
  const k = key.toLowerCase().replace(/[^a-z]/g, "");
  if (!k) return null;
  for (const el of document.querySelectorAll<HTMLElement>(`[data-shortcut~="${k}"]`)) {
    const off = el.getAttribute("aria-disabled") === "true" || (el as HTMLButtonElement).disabled;
    if (!off && visible(el)) return el;
  }
  return null;
}

let keepTabsUntil = 0;

function visibleTabs() {
  return [...document.querySelectorAll<HTMLElement>("[data-sheet-tab]")].filter(visible);
}

function clickTab(tab: HTMLElement, stayInCells: boolean) {
  if (stayInCells) {
    keepTabsUntil = 0;
    tab.click();
    setTimeout(() => {
      const grid = [...document.querySelectorAll<HTMLElement>("[data-excel-grid]")].find(visible);
      grid?.focus({ preventScroll: true });
    }, 0);
    return;
  }
  // The grid takes the focus when its sheet changes; opened by tab shortcut, the keys stay on the
  // sheet tabs until Enter or timeout, so ArrowLeft/ArrowRight or repeating a letter keeps moving.
  keepTabsUntil = performance.now() + 500;
  const keepOut = (e: FocusEvent) => {
    if (performance.now() > keepTabsUntil) document.removeEventListener("focusin", keepOut, true);
    else if (e.target instanceof HTMLElement && e.target.closest(CELLS)) e.target.blur();
  };
  document.addEventListener("focusin", keepOut, true);
  setTimeout(() => document.removeEventListener("focusin", keepOut, true), 600);
  tab.click();
}

/** Opens the sheet tab (marked data-sheet-tab) a letter stands for; false when none starts with it. */
function openSheet(key: string): boolean {
  const tabs = visibleTabs();
  const i = sheetForKey(
    tabs.map((t) => t.dataset.sheetTab ?? ""),
    tabs.findIndex((t) => t.dataset.active === "true"),
    key,
  );
  if (i == null) return false;
  clickTab(tabs[i], false);
  return true;
}

/** Moves to the previous (-1) or next (1) sheet tab. */
function stepSheet(dir: -1 | 1, stayInCells: boolean): boolean {
  const tabs = visibleTabs();
  const i = adjacentSheet(
    tabs.length,
    tabs.findIndex((t) => t.dataset.active === "true"),
    dir,
  );
  if (i == null) return false;
  clickTab(tabs[i], stayInCells);
  return true;
}

function edgeSheet(edge: "first" | "last"): boolean {
  const tabs = visibleTabs();
  if (!tabs.length) return false;
  clickTab(tabs[edge === "first" ? 0 : tabs.length - 1], false);
  return true;
}

/**
 * The keyboard levels of the panel (see KeyLevel), without any hints on the screen. Returns the
 * level, the sidebar line the keys point at (a page's href or groupKey(dropdown); highlighted while
 * the sidebar has the keys), openNav / closeNav for the sidebar's open and close buttons (the sidebar
 * is open at the nav level), and the dropdowns' open state (isGroupOpen / toggleGroup) the keys and
 * the mouse share.
 */
export function useKeyLevels(items: ShortcutItem[]) {
  const router = useRouter();
  const pathname = usePathname();
  // The sidebar is chosen when the panel opens; navigating to a page starts at page level (clicking the sheet enters Excel).
  const [base, setBase] = useState<Base>("nav");
  const [lastPath, setLastPath] = useState(pathname);
  const [cursor, setCursor] = useState<string | null>(null);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setBase("page");
    setCursor(null);
  }
  const [level, setLevel] = useState<KeyLevel>("nav");

  const here = items.find((i) => pathname === i.href || pathname.startsWith(`${i.href}/`))?.href ?? null;
  // The dropdowns opened or closed (by click or keys); untouched, one is open while one of its pages is.
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({});
  const isGroupOpen = useCallback(
    (group: string) => groupOpen[group] ?? items.some((i) => i.group === group && i.href === here),
    [groupOpen, items, here],
  );
  const setGroup = useCallback((group: string, open: boolean) => setGroupOpen((o) => ({ ...o, [group]: open })), []);
  // A click on a heading puts the highlight there: ↓ goes on from it.
  const toggleGroup = useCallback(
    (group: string) => {
      setGroup(group, !isGroupOpen(group));
      setCursor(groupKey(group));
    },
    [setGroup, isGroupOpen],
  );
  /** The last thing used was the sidebar (a page picked there by click or Enter). */
  const fromNav = useRef(false);
  const entries = useMemo(() => navEntries(items, isGroupOpen), [items, isGroupOpen]);
  const pointed = cursor ?? here ?? entries[0]?.key ?? null;

  useEffect(() => {
    const sync = () => setLevel(levelNow(base));
    const syncSoon = () => requestAnimationFrame(sync);
    // A page streams in after it opens: look for its Excel again a moment later.
    const timers = [0, 200, 800].map((ms) => setTimeout(sync, ms));

    const go = (next: Base) => {
      setBase(next);
      if (next !== "nav") setCursor(null);
    };
    const open = (href: string) => {
      go("page");
      fromNav.current = true;
      // A page inside a dropdown keeps it open.
      const g = items.find((i) => i.href === href)?.group;
      if (g) setGroup(g, true);
      if (href !== pathname) router.push(href);
    };
    /** Into a dropdown: it opens, the highlight on its first page. */
    const enter = (group: string) => {
      setGroup(group, true);
      const first = items.find((i) => i.group === group);
      if (first) setCursor(first.href);
    };
    const pointedEntry = entries.find((e) => e.key === pointed) ?? null;

    const onKey = (e: KeyboardEvent) => {
      if (modalOpen() || popupOpen()) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      // Ctrl/Alt + PageUp/PageDown moves between sheet tabs even while inside the grid.
      if ((e.ctrlKey || e.altKey) && !e.metaKey && !e.shiftKey && (e.key === "PageUp" || e.key === "PageDown") && hasExcel()) {
        if (t && isTextBox(t)) return;
        if (stepSheet(e.key === "PageUp" ? -1 : 1, inCells())) e.preventDefault();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Holding a key down: only the arrows go on (moving down the sidebar or across sheet tabs).
      if (e.repeat && !e.key.startsWith("Arrow")) return;
      const now = levelNow(base);

      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        if (now === "cell") {
          // A cell being typed in or the formula bar cancels its own typing first.
          if (t && isTextBox(t)) return;
          (document.activeElement as HTMLElement | null)?.blur();
          go("excel");
          return;
        }
        if (t && isTextBox(t)) {
          // Leaves a box (a search box), after the box has had the Esc itself: a rename or an
          // in-place edit cancelled by it is gone by then, and a blur would save it instead.
          setTimeout(() => {
            if (t.isConnected && document.activeElement === t) t.blur();
          }, 0);
          return;
        }
        if (now === "sheet") go("page");
        else if (now === "page") go("nav");
        // On a page in a dropdown, or on an open dropdown's heading: the dropdown closes, the highlight on its heading.
        else if (now === "nav") {
          const g = pointedEntry?.depth === 1 ? pointedEntry.group : pointedEntry && !pointedEntry.href && pointedEntry.group && isGroupOpen(pointedEntry.group) ? pointedEntry.group : undefined;
          if (g) {
            setGroup(g, false);
            setCursor(groupKey(g));
          }
        }
        return;
      }
      if (now === "cell") return;
      // ↑ ↓ with the sidebar still in use, though a page is open: on from that page's line.
      const vertical = e.key === "ArrowDown" || e.key === "ArrowUp";
      const free = !t || t === document.body || t === document.documentElement;
      if (now === "page" && vertical && !e.shiftKey && !e.defaultPrevented && (inSidebar(t) || (free && fromNav.current)) && sidebarShown()) {
        const next = navStep(items, entries, pointed, e.key === "ArrowDown" ? 1 : -1);
        if (!next) return;
        e.preventDefault();
        t?.blur();
        go("nav");
        setCursor(next);
        return;
      }
      // Typing in a box, or keys a focused control uses itself (Enter / Space on a link or button).
      if (t && t !== document.body && t !== document.documentElement && t.tagName !== "A" && t.tagName !== "BUTTON") return;
      if (t && (t.tagName === "A" || (t.tagName === "BUTTON" && !(now === "sheet" && e.key === "Enter" && t.hasAttribute("data-sheet-tab")))) && (e.key === "Enter" || e.key === " ")) return;

      if (now === "nav") {
        // The highlight moves: a link or heading clicked before must not take the Enter that follows.
        if (t && inSidebar(t) && (e.key.startsWith("Arrow") || isLetter(e))) t.blur();
        const heading = pointedEntry && !pointedEntry.href ? pointedEntry.group : undefined;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          const next = navStep(items, entries, pointed, e.key === "ArrowDown" ? 1 : -1);
          if (!next) return;
          e.preventDefault();
          setCursor(next);
        } else if (e.key === "ArrowRight") {
          if (!heading) return;
          e.preventDefault();
          enter(heading);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          // A page in a dropdown: up to its heading, the dropdown closed; a heading: closes it.
          const g = heading ?? (pointedEntry?.depth === 1 ? pointedEntry.group : undefined);
          if (!g) return;
          setGroup(g, false);
          setCursor(groupKey(g));
        } else if (e.key === "Enter" && pointed) {
          e.preventDefault();
          if (heading) {
            if (isGroupOpen(heading)) setGroup(heading, false);
            else enter(heading);
          } else open(pointed);
        } else if (isLetter(e)) {
          const move = navLetter(items, entries, pointed, e.key);
          if (!move) return;
          e.preventDefault();
          // One line with this letter: a page opens, a dropdown opens with the highlight inside it;
          // several take turns under the highlight (Enter opens).
          if (move.kind === "open") open(move.href);
          else if (move.kind === "enter") enter(move.group);
          else {
            const g = items.find((i) => i.href === move.key)?.group;
            if (g) setGroup(g, true);
            setCursor(move.key);
          }
        }
        return;
      }

      // Sheet tabs: ArrowLeft/ArrowRight/Home/End step across tabs, any letter jumps to a tab, Enter enters the grid.
      if (now === "sheet") {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          if (!stepSheet(e.key === "ArrowLeft" ? -1 : 1, false)) return;
          e.preventDefault();
          return;
        }
        if (e.key === "Home" || e.key === "End") {
          if (!edgeSheet(e.key === "Home" ? "first" : "last")) return;
          e.preventDefault();
          return;
        }
        if (isLetter(e)) {
          if (openSheet(e.key)) {
            e.preventDefault();
            return;
          }
          const button = pageButton(e.key);
          if (!button) return;
          e.preventDefault();
          button.click();
          return;
        }
        if (e.key === "Enter") {
          const grid = [...document.querySelectorAll<HTMLElement>("[data-excel-grid]")].find(visible);
          if (!grid) return;
          e.preventDefault();
          keepTabsUntil = 0;
          grid.focus({ preventScroll: true });
          return;
        }
      }
      // Page level: Shift + a sheet's first letter opens it (and moves focus to the sheet tabs).
      if (isLetter(e) && e.shiftKey && hasExcel()) {
        if (!openSheet(e.key)) return;
        e.preventDefault();
        if (now !== "sheet") go("excel");
        return;
      }
      if (now === "page" && isLetter(e) && !e.shiftKey) {
        const button = pageButton(e.key);
        if (!button) return;
        e.preventDefault();
        button.click();
      }
    };

    // The mouse moves the keys too: sidebar, Excel grid/tabs, or page.
    const onPointer = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t || t.closest('dialog[open], [aria-modal="true"], [role="dialog"]')) return;
      fromNav.current = inSidebar(t);
      const inExcel = Boolean(t.closest("[data-excel-grid], [data-excel-cells], [data-sheet-tab]"));
      const zone = t.closest("[data-key-zone]")?.getAttribute("data-key-zone");
      // A dropdown's icon on the strip opens its small menu beside it (data-nav-popup), not the sidebar.
      // A page's link: nothing yet. Closing the sidebar while the button is still down takes the link away
      // from under the mouse, and the click never opens the page (2026-12-25); opening the page closes it.
      const next: Base | null = zone === "nav" && t.closest("a[href]") ? null : zone === "nav" && !t.closest("[data-nav-popup]") ? "nav" : inExcel ? "excel" : zone ? "page" : null;
      if (next && next !== base) {
        setBase(next);
        if (next !== "nav") setCursor(null);
      }
      syncSoon();
    };

    // Scrolling the page: the arrows scroll it too from now on.
    const onWheel = (e: WheelEvent) => {
      if (!(e.target instanceof Element && inSidebar(e.target))) fromNav.current = false;
    };

    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, { passive: true });
    document.addEventListener("focusin", syncSoon);
    document.addEventListener("focusout", syncSoon);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel);
      document.removeEventListener("focusin", syncSoon);
      document.removeEventListener("focusout", syncSoon);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [base, items, pathname, pointed, router, entries, isGroupOpen, setGroup]);

  // The sidebar's buttons: open = the sidebar has the keys; close = the page has them.
  const openNav = useCallback(() => setBase("nav"), []);
  const closeNav = useCallback(() => {
    setBase("page");
    setCursor(null);
  }, []);

  /** A page clicked in the sidebar: lit at once while it loads; the page already open: back to it. */
  const pick = useCallback(
    (href: string) => {
      if (href === pathname) closeNav();
      else setCursor(href);
    },
    [pathname, closeNav],
  );

  return { level, pointed: level === "nav" ? pointed : null, openNav, closeNav, pick, isGroupOpen, toggleGroup };
}
