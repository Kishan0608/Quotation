"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

export type ShortcutItem = { href: string; label: string };

/**
 * Where the keys go, from the outside in (the user's levels):
 * - nav: the sidebar (when the panel opens): a page's first letter opens it, ↑ ↓ Enter too;
 * - page: the page's own buttons (N = New, S = Save ...);
 * - sheet: an Excel's sheet tabs: Shift + a tab's first letter opens it, Enter goes into the cells;
 * - cell: the Excel's cells take every key (Shift+C types "C").
 * Esc steps out one level: cell → sheet → page → nav.
 */
export type KeyLevel = "nav" | "page" | "sheet" | "cell";

/** The key that opens a page: the first letter of its name (D = Dashboard, L = Loading ...). */
export const shortcutKey = (label: string) => label.trim().charAt(0).toUpperCase();

/**
 * The page a letter opens. Several pages starting with the same letter (Customers, Calculator,
 * Company settings) take turns: pressing C again opens the next one, as in Windows menus.
 */
export function pageForKey(items: ShortcutItem[], key: string, pathname: string): string | null {
  const k = key.toUpperCase();
  const matches = items.filter((i) => shortcutKey(i.label) === k);
  if (!matches.length) return null;
  const here = matches.findIndex((i) => pathname === i.href || pathname.startsWith(`${i.href}/`));
  return matches[(here + 1) % matches.length].href;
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
 * level, the sidebar item the keys point at (highlighted while the sidebar has the keys), and
 * openNav / closeNav for the sidebar's open and close buttons (the sidebar is open at the nav level).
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
  const pointed = cursor ?? here ?? items[0]?.href ?? null;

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
      if (href !== pathname) router.push(href);
    };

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
        return;
      }
      if (now === "cell") return;
      // Typing in a box, or keys a focused control uses itself (Enter / Space on a link or button).
      if (t && t !== document.body && t !== document.documentElement && t.tagName !== "A" && t.tagName !== "BUTTON") return;
      if (t && (t.tagName === "A" || (t.tagName === "BUTTON" && !(now === "sheet" && e.key === "Enter" && t.hasAttribute("data-sheet-tab")))) && (e.key === "Enter" || e.key === " ")) return;

      if (now === "nav") {
        const at = Math.max(0, items.findIndex((i) => i.href === pointed));
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          setCursor(items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].href);
        } else if (e.key === "Enter" && pointed) {
          e.preventDefault();
          open(pointed);
        } else if (isLetter(e)) {
          const matches = items.filter((i) => shortcutKey(i.label) === e.key.toUpperCase());
          if (!matches.length) return;
          e.preventDefault();
          // One page with this letter opens at once; several take turns under the highlight (Enter opens).
          if (matches.length === 1) open(matches[0].href);
          else setCursor(matches[(matches.findIndex((i) => i.href === pointed) + 1) % matches.length].href);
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
      const inExcel = Boolean(t.closest("[data-excel-grid], [data-excel-cells], [data-sheet-tab]"));
      const zone = t.closest("[data-key-zone]")?.getAttribute("data-key-zone");
      const next: Base | null = zone === "nav" && !t.closest("a[href]") ? "nav" : inExcel ? "excel" : zone ? "page" : null;
      if (next && next !== base) {
        setBase(next);
        if (next !== "nav") setCursor(null);
      }
      syncSoon();
    };

    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", syncSoon);
    document.addEventListener("focusout", syncSoon);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", syncSoon);
      document.removeEventListener("focusout", syncSoon);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [base, items, pathname, pointed, router]);

  // The sidebar's buttons: open = the sidebar has the keys; close = the page has them.
  const openNav = useCallback(() => setBase("nav"), []);
  const closeNav = useCallback(() => {
    setBase("page");
    setCursor(null);
  }, []);

  return { level, pointed: level === "nav" ? pointed : null, openNav, closeNav };
}
