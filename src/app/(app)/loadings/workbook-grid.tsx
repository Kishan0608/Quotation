"use client";

import { ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, GripVertical, Plus, Redo2, TableColumnsSplit, Trash2, Undo2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { ItemSuggestList, useItemSuggestions } from "@/components/quotation/item-suggest";
import { RibbonGroup, SheetRibbon } from "@/components/quotation/sheet-ribbon";
import { cn } from "@/lib/cn";
import { useLocalStorage, writeLocalStorage } from "@/lib/use-local-storage";
import type { PickerItem } from "@/lib/inventory/types";
import { borderArea, copyArea, formatArea, mergeArea, pasteClip, shiftSheet, type Area, type Clip, type Shift } from "@/lib/loading/sheet-ops";
import { selectionStats, statText } from "@/lib/loading/status-bar";
import { addr, colIndex, colName, display, isErr, mergeAt, parseRange, typedCell, type Border, type CellStyle, type Value, type WbCell, type WbSheet, type Workbook } from "@/lib/loading/workbook";
import { DEFAULT_SIZE, FONT_SIZES, type BorderPreset, type MergeMode } from "@/lib/quotation/cell-format";
import type { CellFmt } from "@/lib/quotation/types";

const ACCENT = "#217346";
const FONT: CSSProperties = { fontFamily: 'Calibri, Carlito, "Segoe UI", Arial, sans-serif', fontSize: 13 };
const ROW_HEAD = 40;
/** The reference columns' widths, remembered on this computer (they are not part of the file). */
const REF_WIDTHS_KEY = "qp.loading-ref-widths";
const MIN_COL = 24;
const px = (excelWidth: number | undefined) => Math.round((excelWidth ?? 9.1) * 7 + 5);
/** A width on the screen as Excel counts it (the reverse of px). */
const excelWidth = (w: number) => Math.round(Math.min(255, Math.max(0, (w - 5) / 7)) * 100) / 100;
const rowPx = (pt: number | undefined) => Math.round((pt ?? 15) * (4 / 3));

/** "15/10/2026", "15-10-2026", "2026-10-15", "15-Oct-26" -> "2026-10-15" (for a date cell). */
function typedDate(text: string): string | null {
  const t = text.trim();
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = t.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2,4})$/);
  if (m) {
    const mon = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].toLowerCase());
    if (mon >= 0) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${String(mon + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  return null;
}

function edgeShadows(side: "t" | "b" | "l" | "r", b?: Border): string[] {
  if (!b) return [];
  const sign = side === "t" || side === "l" ? "" : "-";
  const xy = (n: number) => (side === "t" || side === "b" ? `0 ${sign}${n}px` : `${sign}${n}px 0`);
  if (b === "double") return [`inset ${xy(1)} 0 #000`, `inset ${xy(2)} 0 #fff`, `inset ${xy(3)} 0 #000`];
  if (b === "medium") return [`inset ${xy(2)} 0 #000`];
  return [`inset ${xy(1)} 0 #000`];
}

function cellCss(s: CellStyle | undefined, numeric: boolean): CSSProperties {
  return {
    // The cell's own font, as in Excel (the user, 2026-12-18: the sheets look as the downloaded file).
    // A font this computer lacks ("Bangle") shows as Arial, as Excel shows it.
    fontFamily: s?.font ? `"${s.font}", ${/^(calibri|carlito)$/i.test(s.font) ? FONT.fontFamily : "Arial, sans-serif"}` : FONT.fontFamily,
    fontSize: s?.size ? Math.round(s.size * (4 / 3) * 10) / 10 : 14.7,
    fontWeight: s?.b ? 700 : 400,
    fontStyle: s?.i ? "italic" : undefined,
    textDecorationLine: s?.u ? "underline" : undefined,
    textDecorationStyle: s?.u === "double" ? "double" : undefined,
    color: s?.color,
    background: s?.fill,
    textAlign: s?.h ?? (numeric ? "right" : "left"),
  };
}

/** Text orientation: angled, stacked or rotated up / down (Excel's Orientation). */
function rotStyle(rot: NonNullable<CellStyle["rot"]>): CSSProperties {
  if (rot === "v") return { display: "inline-block", writingMode: "vertical-rl", textOrientation: "upright", whiteSpace: "nowrap" };
  if (rot === 90) return { display: "inline-block", writingMode: "vertical-rl", transform: "rotate(180deg)", whiteSpace: "nowrap" };
  if (rot === -90) return { display: "inline-block", writingMode: "vertical-rl", whiteSpace: "nowrap" };
  return { display: "inline-block", transform: `rotate(${-rot}deg)` };
}

/** The ribbon's view of a cell's style (it shares Sheet1's ribbon, which speaks CellFmt). */
function fmtOf(s: CellStyle | undefined, merged: boolean): CellFmt {
  return {
    font: s?.font,
    size: s?.size,
    b: s?.b,
    i: s?.i,
    u: s?.u === "double" ? 2 : s?.u ? 1 : undefined,
    color: s?.color,
    fill: s?.fill,
    h: s?.h,
    v: s?.v,
    wrap: s?.wrap,
    indent: s?.indent,
    rot: s?.rot,
    merge: merged ? "merged" : undefined,
  };
}
/** A ribbon change as a style change (a key set to undefined clears it). */
function stylePatch(p: Partial<CellFmt>): Partial<CellStyle> {
  const out: Partial<CellStyle> = {};
  if ("font" in p) out.font = p.font;
  if ("size" in p) out.size = p.size;
  if ("b" in p) out.b = p.b;
  if ("i" in p) out.i = p.i;
  if ("u" in p) out.u = p.u === 2 ? "double" : p.u ? true : undefined;
  if ("color" in p) out.color = p.color;
  if ("fill" in p) out.fill = p.fill;
  if ("h" in p) out.h = p.h;
  if ("v" in p) out.v = p.v;
  if ("wrap" in p) out.wrap = p.wrap;
  if ("indent" in p) out.indent = p.indent;
  if ("rot" in p) out.rot = p.rot;
  return out;
}

/** What one saved sheet can hold (schema.ts). */
const MAX = { rows: 500, cols: 60, cells: 5000, merges: 300 };

/** The cells last copied or cut, kept across the tabs like Excel's clipboard (`text` went to the system clipboard). */
let clip: (Clip & { text: string }) | null = null;
const setClip = (next: typeof clip) => {
  clip = next;
};
const sameText = (a: string, b: string) => a.replace(/\r/g, "").replace(/\n+$/, "") === b.replace(/\r/g, "").replace(/\n+$/, "");

const keep = (e: { preventDefault: () => void }) => e.preventDefault();
const tool =
  "grid size-6 place-items-center rounded-sm border border-transparent text-[#444] transition-colors hover:border-[#c6c6c6] hover:bg-[#e1e1e1] disabled:pointer-events-none disabled:opacity-35";

/** The Excel-style sheet tabs, shared by the invoice sheets and Sheet1. */
export function ExcelTabs({
  names,
  active,
  onSelect,
  onAdd,
  onRename,
  onDelete,
  right,
}: {
  names: string[];
  active: number;
  onSelect: (i: number) => void;
  onAdd: () => void;
  onRename: (i: number, name: string) => void;
  onDelete: (i: number) => void;
  right?: ReactNode;
}) {
  const [renaming, setRenaming] = useState<{ i: number; value: string } | null>(null);
  return (
    <div className="flex items-stretch border-t border-[#c8c8c8] bg-[#f3f3f3] text-[12px] text-[#444]" style={FONT}>
      {/* data-sheet-tab*: Shift + a tab's first letter opens it (layout/nav-shortcuts.ts). */}
      <div className="scroll-thin flex min-w-0 items-stretch overflow-x-auto" data-sheet-tabs>
        {names.map((name, i) =>
          renaming?.i === i ? (
            <input
              key={i}
              autoFocus
              aria-label="Sheet name"
              value={renaming.value}
              maxLength={31}
              onChange={(e) => setRenaming({ i, value: e.target.value })}
              onBlur={() => {
                onRename(i, renaming.value);
                setRenaming(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  onRename(i, renaming.value);
                  setRenaming(null);
                } else if (e.key === "Escape") setRenaming(null);
              }}
              className="w-36 border-x border-[#c8c8c8] bg-white px-2 text-[13px] font-semibold text-[#185c37] outline-none"
            />
          ) : (
            <button
              key={i}
              type="button"
              data-sheet-tab={name}
              data-key={name.trim().charAt(0).toUpperCase()}
              data-active={i === active}
              onClick={() => onSelect(i)}
              onDoubleClick={() => setRenaming({ i, value: name })}
              onContextMenu={(e) => {
                e.preventDefault();
                onDelete(i);
              }}
              title="Double-click to rename · right-click to delete"
              className={cn("-mt-px border-r border-[#c8c8c8] px-4 py-1.5 whitespace-nowrap transition-colors", i === active ? "border-b-2 border-b-[#217346] bg-white font-semibold text-[#185c37]" : "hover:bg-[#e6e6e6]")}
            >
              {name}
            </button>
          ),
        )}
        <button type="button" onClick={onAdd} title="New sheet" aria-label="New sheet" className="mx-1.5 my-1 grid size-6 shrink-0 place-items-center self-center rounded-full text-[#444] hover:bg-[#dcdcdc]">
          <Plus className="size-4" />
        </button>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-4 px-3">{right}</div>
    </div>
  );
}

type Props = {
  sheet: WbSheet;
  /** A cell's worked-out value. */
  value: (a: string) => Value;
  /** A stored formula as the user reads it (Sheet1!@AMOUNT -> Sheet1!F47). */
  showFormula: (f: string) => string;
  /** A typed formula as it is kept (Sheet1!F47 -> Sheet1!@AMOUNT when that is the total). */
  storeFormula: (f: string) => string;
  onCells: (changes: Record<string, WbCell | null>) => void;
  /**
   * The ribbon's formats, borders, merges, pasted cells and inserted / deleted rows and columns, as
   * a change of the whole workbook (formulas on other sheets follow). Without it the ribbon only
   * copies, cuts and pastes values (Sheet1, made from the items).
   */
  onChange?: (change: (wb: Workbook) => Workbook) => void;
  /** Rows / columns that can't be inserted or deleted (the app reads them by position), and why. */
  locked?: { rows: number; cols: number; why: string } | null;
  onUndo: () => void;
  onRedo: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  /** The sheet tabs bar; as a function it gets the status (Average / Count / Sum of the selection) for its right side. */
  tabs: ReactNode | ((status: ReactNode) => ReactNode);
  /** Right-click menu items for a cell. */
  menu?: (p: { c: number; r: number }) => MenuItem[];
  /** Cells to show red (e.g. a line without a price), not saved. */
  mark?: (a: string) => boolean;
  /** A note about the selected cell, next to the formula bar. */
  info?: (a: string) => string | null;
  /** A small card beside the selected cell (e.g. ACT INV: a charge's previous and current amount). */
  note?: (a: string) => CellNote | null;
  /** Fill the parent's height (the page gives the workbook a fixed, full-screen size). */
  fill?: boolean;
  /** Fields at the right end of the ribbon (the loading's Consignee, Invoice no. ...). */
  ribbonExtra?: ReactNode;
  /** Cells where typing opens inventory suggestions (Sheet1 ITEMS column). */
  suggestAt?: (a: string) => boolean;
  /** Called when an inventory item is chosen from the suggestions. */
  onPickItem?: (a: string, item: PickerItem) => void;
  /** Column to select after picking an item (e.g. QTY on Sheet1). */
  suggestNextCol?: number;
  /**
   * Screen-only blurred reference columns (e.g. Prev. Quote / Prev. Loading), never exported to
   * Excel: each stands before sheet column `col` (after the sheet when `col` is past it).
   */
  refCols?: RefCol[];
  /** The user dragged a reference column before sheet column `before` (null: back to its place). */
  onMoveRefCol?: (label: string, before: number | null) => void;
  /** Columns made wider or narrower by their heading's edge (sheet column -> Excel width). */
  onWidths?: (widths: Record<number, number>) => void;
};

/** The card beside the selected cell: a title, label / amount rows (`strong`: the one that counts), a line under them. */
export type CellNote = { title?: string; rows: { label: string; value: string; strong?: boolean }[]; foot?: string };

/**
 * The note card, on the selected cell's side with a small pointer to it (the user, 2026-12-18: "a
 * small pop-up in a container on the field's side", not by the formula bar). It sits in the cell, so
 * it scrolls with it and goes under the row / column headings; clicks go through it to the cells.
 * `flip`: on the cell's left (near the sheet's right end).
 */
function CellNoteCard({ note, flip }: { note: CellNote; flip: boolean }) {
  return (
    <div
      role="note"
      className={cn(
        "pointer-events-none absolute top-[-7px] z-[45] w-max max-w-[280px] min-w-[200px] animate-fade-in rounded-xl border border-slate-200 bg-white px-3 py-2 text-left font-sans text-[11.5px] leading-snug font-normal whitespace-normal text-slate-700 not-italic shadow-pop",
        flip ? "right-[calc(100%+10px)]" : "left-[calc(100%+10px)]",
      )}
    >
      <span aria-hidden="true" className={cn("absolute top-3 size-2.5 rotate-45 border-slate-200 bg-white", flip ? "-right-[6px] border-t border-r" : "-left-[6px] border-b border-l")} />
      {note.title ? <p className="mb-1 truncate text-[10.5px] font-semibold tracking-wide text-slate-500 uppercase">{note.title}</p> : null}
      <div className="space-y-0.5">
        {note.rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-4">
            <span className={row.strong ? "text-slate-700" : "text-slate-500"}>{row.label}</span>
            <span className={cn("num whitespace-nowrap", row.strong ? "font-semibold text-slate-900" : "text-slate-700")}>{row.value}</span>
          </div>
        ))}
      </div>
      {note.foot ? <p className="mt-1.5 border-t border-slate-100 pt-1.5 text-[11px] text-slate-500">{note.foot}</p> : null}
    </div>
  );
}

/** A screen-only cell that can be typed in (INVOICE Diff %): its value to edit, and what to do with the text typed. */
type RefEdit = { value: string; onCommit: (text: string) => void };

/** How a screen-only cell's text looks: grey, slanted, a little soft (clear under the mouse). */
const REF_TEXT =
  "flex h-full w-full items-center justify-center overflow-hidden px-1.5 text-[11.5px] whitespace-nowrap text-[#64748b] italic blur-[0.35px] transition-[filter,color] hover:text-[#334155] hover:blur-none";

type RefCol = {
  col: number;
  label: string;
  width: number;
  headAt?: (r: number) => boolean;
  cell: (r: number) => { text: string; title?: string; edit?: RefEdit } | null;
};

/**
 * A screen-only cell the user can type in (the user, 2026-12-18: the INVOICE's Diff % of a line,
 * 3.39 -> 3.5): it looks as the other screen-only cells ("the same colour"), a click opens a box over
 * it; leaving the box or Enter keeps the text, Esc puts it back. The box keeps its keys and pastes
 * from the sheet around it.
 */
function RefEditCell({ text, title, edit }: { text: string; title?: string; edit: RefEdit }) {
  const [draft, setDraft] = useState<string | null>(null);
  const closed = useRef(false);
  const close = (el: HTMLElement, save: boolean) => {
    if (closed.current) return;
    closed.current = true;
    const next = draft;
    setDraft(null);
    if (save && next != null && next.trim() !== edit.value.trim()) edit.onCommit(next);
    (el.closest("[data-excel-grid]") as HTMLElement | null)?.focus({ preventScroll: true });
  };
  if (draft == null)
    return (
      <button
        type="button"
        title={title}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => {
          closed.current = false;
          setDraft(edit.value);
        }}
        className={cn(REF_TEXT, "cursor-text border-0 bg-transparent p-0")}
      >
        {text}
      </button>
    );
  return (
    <input
      autoFocus
      value={draft}
      aria-label={title ?? "Value"}
      onChange={(e) => setDraft(e.target.value)}
      onMouseDown={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
      onCopy={(e) => e.stopPropagation()}
      onCut={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          close(e.currentTarget, true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          close(e.currentTarget, false);
        }
      }}
      onBlur={(e) => close(e.currentTarget, true)}
      className="absolute inset-0 z-40 h-full w-full bg-white px-1.5 text-center text-[12px] text-[#1f1f1f] outline-none"
      style={{ border: `2px solid ${ACCENT}`, ...FONT, fontSize: 12 }}
    />
  );
}
/** The two edges of heading k to drag: its right one, and the left one (the column before it). */
function ColEdges({ k, can, onStart, onFit }: { k: number; can: (k: number) => boolean; onStart: (k: number, e: ReactMouseEvent) => void; onFit: (k: number) => void }) {
  return [k, k - 1].filter(can).map((n) => (
    <span
      key={n}
      role="separator"
      aria-orientation="vertical"
      onMouseDown={(e) => onStart(n, e)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onFit(n);
      }}
      className={cn("absolute top-0 z-10 h-full w-[5px] cursor-col-resize hover:bg-[#217346]/40", n === k ? "right-0" : "left-0")}
    />
  ));
}

/** A column on the screen: a sheet column, or a reference column standing before sheet column c. */
type ShownCol = { c: number; rc?: RefCol };

export type MenuItem = { label: string; run: () => void; danger?: boolean };

type Pos = { c: number; r: number };
type Editing = { value: string; via: "cell" | "bar" };

/** One sheet, typed into like Excel: values, formulas (=E16*0.02), the formula bar and the Home ribbon. */
export function WorkbookGrid({ sheet, value, showFormula, storeFormula, onCells, onChange, locked, onUndo, onRedo, canUndo = true, canRedo = true, tabs, menu, mark, info, note, fill = false, ribbonExtra, suggestAt, onPickItem, suggestNextCol, refCols, onMoveRefCol, onWidths }: Props) {
  // A reference column being dragged, and where it would go (before this sheet column).
  const [dragRef, setDragRef] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  useEffect(() => {
    if (!ctx) return;
    const close = () => setCtx(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [ctx]);
  const [sel, setSel] = useState<Pos>({ c: 0, r: 1 });
  const [anchor, setAnchor] = useState<Pos>({ c: 0, r: 1 });
  const [editing, setEditingState] = useState<Editing | null>(null);
  // The edit as typed so far, also read by handlers that run before the next render (a ribbon press).
  const editRef = useRef<Editing | null>(null);
  const setEditing = (e: Editing | null) => {
    editRef.current = e;
    setEditingState(e);
  };
  /** Format Painter: the copied formats (rows x columns), pasted on the next selection. */
  const [painter, setPainter] = useState<(CellStyle | undefined)[][] | null>(null);
  const drag = useRef(false);
  const afterDrag = useRef<() => void>(() => undefined);
  const gridRef = useRef<HTMLDivElement>(null);
  // A reference column dragged near (or past) the grid's left / right edge scrolls the sheet sideways,
  // faster the further out, so it goes next to any column in one drag, as Excel scrolls while
  // dragging (the user, 2026-12-08). The row numbers stay over the cells: the left edge is after them.
  const edgeScroll = useRef<{ x: number; y: number; raf: number | null }>({ x: 0, y: 0, raf: null });
  useEffect(() => {
    if (!dragRef) return;
    const s = edgeScroll.current;
    const EDGE = 56;
    const step = () => {
      s.raf = null;
      const el = gridRef.current;
      if (!el) return;
      const box = el.getBoundingClientRect();
      if (s.y < box.top - 80 || s.y > box.bottom) return;
      const left = box.left + ROW_HEAD;
      const dx = s.x > box.right - EDGE ? s.x - (box.right - EDGE) : s.x < left + EDGE ? s.x - (left + EDGE) : 0;
      const room = dx > 0 ? el.scrollWidth - el.clientWidth - el.scrollLeft : el.scrollLeft;
      if (!dx || room <= 0) return;
      el.scrollLeft += Math.sign(dx) * Math.min(32, 4 + Math.abs(dx) / 2);
      s.raf = requestAnimationFrame(step);
    };
    const over = (e: DragEvent) => {
      s.x = e.clientX;
      s.y = e.clientY;
      if (s.raf == null) s.raf = requestAnimationFrame(step);
    };
    window.addEventListener("dragover", over);
    return () => {
      window.removeEventListener("dragover", over);
      if (s.raf != null) cancelAnimationFrame(s.raf);
      s.raf = null;
    };
  }, [dragRef]);
  // Like Excel, the columns and rows run on to the edges of the window, not just as far as the sheet is used.
  const [area, setArea] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setArea({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  let fillCols = 0;
  for (let w = ROW_HEAD; w < area.w && fillCols < 60; fillCols++) w += px(sheet.widths[fillCols]);
  // Like Excel: empty rows fill the screen and below, so the sheet scrolls even when empty (the user, 2026-12-19).
  const rows = Math.max(sheet.rows, Math.ceil(area.h / 20) + 20, ...Object.keys(sheet.cells).map((a) => Number(a.replace(/^[A-Z]+/, "")) + 20));
  const cols = Math.max(sheet.cols, fillCols);
  const widths = Array.from({ length: cols }, (_, c) => px(sheet.widths[c]));
  // The columns as shown: the reference columns stand between the sheet's, where the user put them
  // (the user, 2026-12-07: moved next to the price to check the previous and current rate).
  const refsBefore = new Map<number, RefCol[]>();
  for (const rc of refCols ?? []) {
    const at = Math.min(Math.max(0, rc.col), cols);
    refsBefore.set(at, [...(refsBefore.get(at) ?? []), rc]);
  }
  const shownCols: ShownCol[] = [];
  for (let c = 0; c <= cols; c++) {
    for (const rc of refsBefore.get(c) ?? []) shownCols.push({ c, rc });
    if (c < cols) shownCols.push({ c });
  }
  const refWidthsRaw = useLocalStorage(REF_WIDTHS_KEY);
  const refWidths = useMemo<Record<string, number>>(() => {
    try {
      const saved = JSON.parse(refWidthsRaw ?? "{}");
      return saved && typeof saved === "object" ? saved : {};
    } catch {
      return {};
    }
  }, [refWidthsRaw]);
  const shownWidth = (d: ShownCol) => (d.rc ? (refWidths[d.rc.label] ?? d.rc.width) : widths[d.c]);
  // ---- Column widths: drag a heading's right edge, double-click it to fit the text, as in Excel
  // (the user, 2026-12-25). With whole columns selected all of them take the width.
  const saveWidth = (d: ShownCol, w: number | ((c: number) => number | null)) => {
    if (d.rc) {
      if (typeof w === "number") writeLocalStorage(REF_WIDTHS_KEY, JSON.stringify({ ...refWidths, [d.rc.label]: w }));
      return;
    }
    const [c1, c2] = [Math.min(sel.c, anchor.c), Math.max(sel.c, anchor.c)];
    const whole = Math.min(sel.r, anchor.r) === 1 && Math.max(sel.r, anchor.r) >= rows && d.c >= c1 && d.c <= c2;
    const next: Record<number, number> = {};
    for (let c = whole ? c1 : d.c; c <= (whole ? c2 : d.c); c++) {
      const to = typeof w === "number" ? w : w(c);
      if (to != null && to !== widths[c]) next[c] = excelWidth(to);
    }
    if (Object.keys(next).length) onWidths?.(next);
  };
  const startResize = (k: number, e: ReactMouseEvent) => {
    // Not a selection, and not the drag that moves a reference column.
    e.preventDefault();
    e.stopPropagation();
    if (e.button !== 0) return;
    commitEdit();
    const d = shownCols[k];
    const table = gridRef.current?.querySelector("table");
    const col = table?.querySelectorAll("col")[k + 1];
    if (!table || !col) return;
    const from = shownWidth(d);
    const total = ROW_HEAD + shownCols.reduce((s, x) => s + shownWidth(x), 0);
    const startX = e.clientX;
    let last = from;
    // Only the table's own widths move while dragging; the sheet takes the width at the end.
    const show = (w: number) => {
      col.style.width = `${w}px`;
      table.style.width = `${total + w - from}px`;
    };
    const move = (ev: globalThis.MouseEvent) => {
      last = Math.min(px(255), Math.max(MIN_COL, Math.round(from + ev.clientX - startX)));
      show(last);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.style.removeProperty("cursor");
      if (last === from) return;
      show(from); // as React drew it; the new width comes with the sheet
      saveWidth(d, last);
    };
    document.body.style.setProperty("cursor", "col-resize");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  /** The width the column's longest text needs (merged and wrapped cells aside); null: an empty column. */
  const textWidth = (c: number): number | null => {
    let most = 0;
    const range = document.createRange();
    for (const td of gridRef.current?.querySelectorAll<HTMLTableCellElement>("td[data-a]") ?? []) {
      const p = td.dataset.a!.match(/^([A-Z]+)/)![1];
      const box = td.firstElementChild;
      if (p !== colName(c) || td.colSpan > 1 || !box?.textContent || box.classList.contains("whitespace-normal")) continue;
      range.selectNodeContents(box);
      most = Math.max(most, range.getBoundingClientRect().width);
    }
    return most ? Math.min(px(255), Math.max(MIN_COL, Math.ceil(most) + 12)) : null;
  };
  const fitWidth = (k: number) => {
    const d = shownCols[k];
    if (!d.rc) return saveWidth(d, textWidth);
    const rest = { ...refWidths };
    delete rest[d.rc.label];
    writeLocalStorage(REF_WIDTHS_KEY, JSON.stringify(rest));
  };
  const canResize = (k: number) => k >= 0 && Boolean(shownCols[k].rc || onWidths);
  /** Reference columns between sheet columns c1 and c2 (a merged cell over them spans them too). */
  const refsInside = (c1: number, c2: number) => {
    let n = 0;
    for (let c = c1 + 1; c <= c2; c++) n += refsBefore.get(c)?.length ?? 0;
    return n;
  };
  const formats = Boolean(onChange);

  // A row with no height set fits its biggest font, as Excel sizes it (11pt -> 15pt, 14pt -> 19pt).
  const fitPt = new Map<number, number>();
  for (const [a, cell] of Object.entries(sheet.cells)) {
    const size = cell.s?.size;
    if (!size || size <= 11) continue;
    const r = Number(a.replace(/^[A-Z]+/, ""));
    fitPt.set(r, Math.max(fitPt.get(r) ?? 15, Math.round(size * 1.36 * 4) / 4));
  }

  // Merged cells: the top-left one spans, the rest are covered.
  const spans = new Map<string, { cs: number; rs: number }>();
  const covered = new Set<string>();
  const mergeAreas: Area[] = [];
  for (const m of sheet.merges) {
    const rg = parseRange(m);
    if (!rg) continue;
    mergeAreas.push(rg);
    spans.set(addr(rg.c1, rg.r1), { cs: rg.c2 - rg.c1 + 1, rs: rg.r2 - rg.r1 + 1 });
    for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) if (r !== rg.r1 || c !== rg.c1) covered.add(addr(c, r));
  }

  /** A reference column's cell in row r (it stands before sheet column `before`); not a sheet cell, never typed in. */
  const refCell = (rc: RefCol, before: number, r: number) => {
    // Inside a merged cell (the title, the date lines) the merged cell runs over it.
    if (mergeAreas.some((m) => r >= m.r1 && r <= m.r2 && m.c1 < before && before <= m.c2)) return null;
    const head = Boolean(rc.headAt?.(r));
    const item = head ? null : rc.cell(r);
    return (
      <td
        key={`ref-${rc.label}`}
        title={item?.title}
        className="relative p-0 align-bottom"
        style={{ padding: 0, background: head ? "#969696" : "#f8fafc", boxShadow: head ? "inset 0 0 0 1px #000" : "inset -1px 0 0 #e3e3e3, inset 0 -1px 0 #e3e3e3" }}
      >
        {head ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-1 text-[11px] font-bold text-black" style={{ fontFamily: '"Times New Roman", serif' }}>
            {rc.label.toUpperCase()}
          </div>
        ) : item?.edit ? (
          <RefEditCell text={item.text} title={item.title} edit={item.edit} />
        ) : item ? (
          <div className={REF_TEXT}>{item.text}</div>
        ) : null}
      </td>
    );
  };

  // Effective border of any cell (c, r), including merged cells' outer edges, so shared borders stay 1px without gaps.
  const edgeAt = (c: number, r: number, side: "t" | "b" | "l" | "r"): Border | undefined => {
    if (c < 0 || r < 1) return undefined;
    const m = mergeAt(sheet, c, r);
    if (m) {
      const owner = sheet.cells[addr(m.c1, m.r1)]?.s;
      if (side === "t") return r === m.r1 ? owner?.bt : undefined;
      if (side === "b") return r === m.r2 ? (sheet.cells[addr(c, m.r2)]?.s?.bb ?? owner?.bb) : undefined;
      if (side === "l") return c === m.c1 ? owner?.bl : undefined;
      return c === m.c2 ? (sheet.cells[addr(m.c2, r)]?.s?.br ?? owner?.br) : undefined;
    }
    const s = sheet.cells[addr(c, r)]?.s;
    return side === "t" ? s?.bt : side === "b" ? s?.bb : side === "l" ? s?.bl : s?.br;
  };

  const raw = (a: string) => {
    const cell = sheet.cells[a];
    if (!cell) return "";
    if (cell.f) return showFormula(cell.f);
    return cell.v == null ? "" : String(cell.v);
  };
  const selA = addr(sel.c, sel.r);
  // The selection, grown over the merged cells it touches (as Excel selects them whole).
  const range: Area = { c1: Math.min(sel.c, anchor.c), c2: Math.max(sel.c, anchor.c), r1: Math.min(sel.r, anchor.r), r2: Math.max(sel.r, anchor.r) };
  for (let grown = true; grown; ) {
    grown = false;
    for (const m of mergeAreas) {
      if (m.c1 > range.c2 || m.c2 < range.c1 || m.r1 > range.r2 || m.r2 < range.r1) continue;
      if (m.c1 < range.c1 || m.c2 > range.c2 || m.r1 < range.r1 || m.r2 > range.r2) {
        Object.assign(range, { c1: Math.min(range.c1, m.c1), c2: Math.max(range.c2, m.c2), r1: Math.min(range.r1, m.r1), r2: Math.max(range.r2, m.r2) });
        grown = true;
      }
    }
  }
  const single = range.c1 === range.c2 && range.r1 === range.r2 ? true : mergeAreas.some((m) => m.c1 === range.c1 && m.c2 === range.c2 && m.r1 === range.r1 && m.r2 === range.r2);
  // The card beside the selected cell: one cell selected, not while typing in it or painting formats.
  const noteNow = note && single && !editing && !painter ? note(selA) : null;

  // Excel's status bar, its Count and Sum of the selected cells (the user, 2026-12-08: no Average).
  // A merged area counts once.
  const stats = single
    ? null
    : selectionStats(
        (function* () {
          for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) yield { v: value(addr(c, r)), fmt: sheet.cells[addr(c, r)]?.s?.fmt };
        })(),
      );
  const status = stats ? (
    <span className="flex items-center gap-4 whitespace-nowrap tabular-nums" aria-live="polite">
      <span>Count: {stats.count}</span>
      {stats.numbers ? (
        <span>
          Sum: <b className="text-[#185c37]">{statText(stats.sum, stats.fmt)}</b>
        </span>
      ) : null}
    </span>
  ) : null;

  const focusGrid = () => requestAnimationFrame(() => gridRef.current?.focus({ preventScroll: true }));
  const select = (p: Pos, extend = false) => {
    const m = mergeAt(sheet, p.c, p.r);
    const at = m ? { c: m.c1, r: m.r1 } : p;
    setSel(at);
    if (!extend) setAnchor(at);
    requestAnimationFrame(() => gridRef.current?.querySelector(`[data-a="${addr(at.c, at.r)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  };
  const move = (dc: number, dr: number, extend = false) => {
    const m = mergeAt(sheet, sel.c, sel.r);
    let c = sel.c + dc;
    let r = sel.r + dr;
    if (m && !extend) {
      if (dc > 0) c = m.c2 + 1;
      if (dr > 0) r = m.r2 + 1;
    }
    select({ c: Math.min(Math.max(0, c), cols - 1), r: Math.min(Math.max(1, r), rows) }, extend);
  };

  const commit = (text: string, at = selA) => {
    const old = sheet.cells[at];
    let cell = typedCell(text, old);
    if (cell?.f) cell = { ...cell, f: storeFormula(cell.f) };
    else if (cell && typeof cell.v === "string" && /mmm/i.test(old?.s?.fmt ?? "")) {
      const iso = typedDate(cell.v);
      if (iso) cell = { ...cell, v: iso };
    }
    const same = (old?.f ?? null) === (cell?.f ?? null) && (old?.v ?? null) === (cell?.v ?? null);
    if (!same) onCells({ [at]: cell });
  };
  /** Saves the cell being typed in (once, however many handlers ask). */
  const commitEdit = () => {
    const e = editRef.current;
    if (!e) return;
    setEditing(null);
    commit(e.value);
  };

  const finishEdit = (dc: number, dr: number) => {
    commitEdit();
    move(dc, dr);
    focusGrid();
  };

  // Inventory suggestions while typing in an Items cell (same list & keyboard flow as quotation sheets).
  const suggestActive = Boolean(editing && editing.via === "cell" && suggestAt?.(selA));
  const suggest = useItemSuggestions(suggestActive && editing ? editing.value : null);
  const [suggestRaw, setSuggestState] = useState({ q: "", active: -1, closed: false });
  const suggestState = suggestRaw.q === suggest.query ? suggestRaw : { q: suggest.query, active: -1, closed: false };
  const suggestOpen = suggestActive && suggest.query !== "" && !suggestState.closed && (suggest.items.length > 0 || suggest.loading || suggest.done);
  const [suggestPos, setSuggestPos] = useState<CSSProperties | null>(null);
  useEffect(() => {
    if (!suggestOpen) return;
    const place = () => {
      const el = gridRef.current?.querySelector<HTMLElement>("[data-cell-editor]");
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = Math.max(rect.width, 400);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      const below = window.innerHeight - rect.bottom;
      const cap = 380;
      setSuggestPos(
        below >= 240 || below >= rect.top
          ? { left, width, top: rect.bottom + 2, maxHeight: Math.min(cap, below - 12) }
          : { left, width, bottom: window.innerHeight - rect.top + 2, maxHeight: Math.min(cap, rect.top - 12) },
      );
    };
    const raf = requestAnimationFrame(place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [suggestOpen, selA]);

  const pickSuggestion = (item: PickerItem) => {
    const at = selA;
    const r = sel.r;
    setEditing(null);
    onPickItem?.(at, item);
    if (suggestNextCol != null) select({ c: suggestNextCol, r });
    focusGrid();
  };

  const suggestKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!suggestOpen) return false;
    const n = suggest.items.length;
    const { active } = suggestState;
    if (e.key === "ArrowDown") {
      if (n) setSuggestState({ ...suggestState, active: Math.min(active + 1, n - 1) });
      return true;
    }
    if (e.key === "ArrowUp" && active >= 0) {
      setSuggestState({ ...suggestState, active: active - 1 });
      return true;
    }
    if ((e.key === "Enter" || e.key === "Tab") && active >= 0 && active < n) {
      pickSuggestion(suggest.items[active]);
      return true;
    }
    if (e.key === "Escape") {
      setSuggestState({ ...suggestState, closed: true });
      return true;
    }
    return false;
  };

  const clearRange = () => {
    const changes: Record<string, WbCell | null> = {};
    for (let r = range.r1; r <= range.r2; r++)
      for (let c = range.c1; c <= range.c2; c++) {
        const a = addr(c, r);
        const old = sheet.cells[a];
        if (old && (old.v != null || old.f)) changes[a] = old.s ? { s: old.s } : null;
      }
    if (Object.keys(changes).length) onCells(changes);
  };

  // ---- Ribbon: formats, borders, merges ----------------------------------------------
  /** Changes this sheet (checked first on the sheet as it is now: a saved sheet has limits). */
  const change = (fn: (s: WbSheet) => WbSheet, check?: (s: WbSheet) => string | null) => {
    if (!onChange) return false;
    const preview = fn(sheet);
    const problem = check?.(preview) ?? (Object.keys(preview.cells).length > MAX.cells ? "Too many cells on one sheet: select a smaller area." : null);
    if (problem) {
      toast.error(problem);
      return false;
    }
    onChange((wb) => ({ sheets: wb.sheets.map((s) => (s.name === sheet.name ? fn(s) : s)) }));
    return true;
  };
  const format = (fn: (s: CellStyle, c: number, r: number) => CellStyle | undefined) => change((s) => formatArea(s, range, fn));
  const onFormat = (patch: Partial<CellFmt>) => {
    const p = stylePatch(patch);
    format((s) => ({ ...s, ...p }));
  };
  const fontStep = (dir: 1 | -1) =>
    format((s) => {
      const size = s.size ?? DEFAULT_SIZE;
      const next = dir > 0 ? (FONT_SIZES.find((x) => x > size) ?? size) : ([...FONT_SIZES].reverse().find((x) => x < size) ?? size);
      return { ...s, size: next === DEFAULT_SIZE ? undefined : next };
    });
  const indentBy = (dir: 1 | -1) => format((s) => ({ ...s, indent: Math.max(0, Math.min(15, (s.indent ?? 0) + dir)) || undefined }));
  const applyBorder = (preset: BorderPreset) => change((s) => borderArea(s, range, preset));
  const applyMerge = (mode: MergeMode) => {
    if (mode !== "unmerge" && range.c1 === range.c2 && range.r1 === range.r2) {
      toast.info("Select two or more cells to merge them.");
      return;
    }
    const dropped = mergeArea(sheet, range, mode).dropped;
    const done = change(
      (s) => mergeArea(s, range, mode).sheet,
      (s) => (s.merges.length > MAX.merges ? "Too many merged cells on one sheet." : null),
    );
    if (done && dropped) toast.info("Merging keeps only the upper-left value.");
  };

  const togglePainter = () => {
    if (painter) setPainter(null);
    else {
      setPainter(copyArea(sheet, range).cells.map((row) => row.map((c) => c?.s)));
      toast.info("Format Painter: now select the cells to paste the format on (Esc to cancel).", { duration: 2500 });
    }
  };
  /** The Format Painter's formats on the selection, repeated over it like Excel. */
  const applyPainter = () => {
    if (!painter) return;
    const h = painter.length;
    const w = painter[0]?.length ?? 1;
    const at = { ...range };
    change((s) => formatArea(s, at, (_s, c, r) => painter[(r - at.r1) % h]?.[(c - at.c1) % w]));
    setPainter(null);
  };

  // ---- Clipboard ------------------------------------------------------------------------
  const copyText = () => {
    const lines: string[] = [];
    for (let r = range.r1; r <= range.r2; r++) {
      const row: string[] = [];
      for (let c = range.c1; c <= range.c2; c++) row.push(display(value(addr(c, r)), sheet.cells[addr(c, r)]?.s?.fmt));
      lines.push(row.join("\t"));
    }
    return lines.join("\n");
  };
  /** Copy / cut: the system clipboard gets the values, this sheet keeps the cells (formulas, formats). */
  const copyCells = (cut: boolean) => {
    const text = copyText();
    setClip({ ...copyArea(sheet, range, cut && formats), text });
    navigator.clipboard?.writeText(text).catch(() => undefined);
    if (cut && !formats) clearRange();
    toast.success(cut && formats ? "Cut: select where it goes and paste (Ctrl+V)." : "Copied.");
  };
  /** Paste: the cells copied here (formulas moved along, formats) when the clipboard still holds them, else the text. */
  const pasteText = (text: string | null) => {
    const own = clip;
    if (onChange && own && (text == null || sameText(text, own.text))) {
      const at = { ...range };
      onChange((wb) => pasteClip(wb, sheet.name, at, own, cols));
      if (own.cut) setClip(null);
      return;
    }
    if (!text) return;
    const rowsIn = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
    const changes: Record<string, WbCell | null> = {};
    rowsIn.forEach((cells, dr) =>
      cells.forEach((t, dc) => {
        const c = range.c1 + dc;
        const r = range.r1 + dr;
        if (c >= cols) return;
        const a = addr(c, r);
        let cell = typedCell(t, sheet.cells[a]);
        if (cell?.f) cell = { ...cell, f: storeFormula(cell.f) };
        changes[a] = cell;
      }),
    );
    onCells(changes);
  };
  const ribbonPaste = async () => {
    try {
      pasteText(await navigator.clipboard.readText());
    } catch {
      if (clip) pasteText(null);
      else toast.info("Use Ctrl+V to paste.");
    }
    focusGrid();
  };

  // ---- Rows and columns -------------------------------------------------------------------
  const shift = (s: Shift) => {
    if (!onChange) return;
    if (locked && (s.axis === "r" ? s.at <= locked.rows : s.at < locked.cols)) {
      toast.error(locked.why);
      return;
    }
    if (s.count > 0 && s.axis === "r" && sheet.rows + s.count > MAX.rows) {
      toast.error(`A sheet holds up to ${MAX.rows} rows.`);
      return;
    }
    // The sheet's own columns and the ones in use (the screen shows more, to fill its width).
    const usedCols = Math.max(sheet.cols, ...Object.keys(sheet.cells).map((a) => colIndex(a.replace(/\d+$/, "")) + 1));
    if (s.count > 0 && s.axis === "c" && usedCols + s.count > MAX.cols) {
      toast.error(`A sheet holds up to ${MAX.cols} columns.`);
      return;
    }
    if (s.axis === "c" && cols + s.count < 1) return;
    onChange((wb) => shiftSheet(wb, sheet.name, s));
    if (s.count < 0) select({ c: Math.min(range.c1, Math.max(0, cols + (s.axis === "c" ? s.count : 0) - 1)), r: range.r1 });
  };
  const nRows = range.r2 - range.r1 + 1;
  const nCols = range.c2 - range.c1 + 1;
  const onlyMenu = "On Sheet1, add and remove lines from the right-click menu";

  // The Format Painter goes on when the mouse is let go (after a drag over cells).
  useEffect(() => {
    afterDrag.current = () => {
      if (painter) applyPainter();
    };
  });
  useEffect(() => {
    const up = () => {
      if (!drag.current) return;
      drag.current = false;
      afterDrag.current();
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key;
    const k = key.toLowerCase();
    if (ctrl && k === "z") {
      e.preventDefault();
      if (e.shiftKey) onRedo();
      else onUndo();
    } else if (ctrl && k === "y") {
      e.preventDefault();
      onRedo();
    } else if (ctrl && (k === "c" || k === "x")) {
      e.preventDefault();
      copyCells(k === "x");
    } else if (ctrl && formats && (k === "b" || k === "i" || k === "u")) {
      e.preventDefault();
      const s = sheet.cells[selA]?.s;
      onFormat(k === "b" ? { b: !s?.b } : k === "i" ? { i: !s?.i } : { u: s?.u ? undefined : 1 });
    } else if (key === "Escape") {
      // Cancelling the painter or a cut keeps the cells; otherwise Esc leaves them (nav-shortcuts.ts).
      if (painter || clip?.cut) e.preventDefault();
      if (painter) setPainter(null);
      if (clip?.cut) setClip(null);
    } else if (key.startsWith("Arrow")) {
      e.preventDefault();
      const [dc, dr] = key === "ArrowLeft" ? [-1, 0] : key === "ArrowRight" ? [1, 0] : key === "ArrowUp" ? [0, -1] : [0, 1];
      move(dc, dr, e.shiftKey);
    } else if (key === "Tab") {
      e.preventDefault();
      move(e.shiftKey ? -1 : 1, 0);
    } else if (key === "Enter") {
      e.preventDefault();
      move(0, e.shiftKey ? -1 : 1);
    } else if (key === "F2") {
      e.preventDefault();
      setEditing({ value: raw(selA), via: "cell" });
    } else if (key === "Delete" || key === "Backspace") {
      e.preventDefault();
      clearRange();
    } else if (key === "Home") {
      e.preventDefault();
      select(ctrl ? { c: 0, r: 1 } : { c: 0, r: sel.r });
    } else if (key.length === 1 && !ctrl && !e.altKey) {
      e.preventDefault();
      setEditing({ value: key, via: "cell" });
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (editing) return;
    e.preventDefault();
    pasteText(e.clipboardData.getData("text/plain"));
  };

  // Do not steal focus into cells on mount, so page shortcuts (L, Q, C, E, S) work immediately.

  const selected = sheet.cells[selA];
  const barValue = editing ? editing.value : raw(selA);
  const activeFmt = fmtOf(selected?.s, Boolean(mergeAt(sheet, sel.c, sel.r)));

  return (
    <div className={cn("overflow-hidden rounded-xl border border-[#c8c8c8] bg-white shadow-card", fill && "flex h-full flex-col")} style={FONT}>
      {/* Ribbon (Excel's Home tab). Pressing anything on it first saves the cell being typed in. */}
      <div onMouseDownCapture={commitEdit}>
        <SheetRibbon
          end={ribbonExtra}
          readOnly={false}
          formatReadOnly={!formats}
          fmt={activeFmt}
          painterOn={painter != null}
          onPaste={ribbonPaste}
          onCut={() => {
            copyCells(true);
            focusGrid();
          }}
          onCopy={() => {
            copyCells(false);
            focusGrid();
          }}
          onPainter={togglePainter}
          onFormat={onFormat}
          onFontStep={fontStep}
          onIndent={indentBy}
          onBorder={applyBorder}
          onMerge={applyMerge}
          onDone={focusGrid}
          before={
            <RibbonGroup label="Undo">
              <div className="flex flex-col gap-1">
                <button type="button" className={tool} onMouseDown={keep} onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo">
                  <Undo2 className="size-4" />
                </button>
                <button type="button" className={tool} onMouseDown={keep} onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl+Y)" aria-label="Redo">
                  <Redo2 className="size-4" />
                </button>
              </div>
            </RibbonGroup>
          }
          after={
            <RibbonGroup label="Cells">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-0.5">
                  <button type="button" className={tool} onMouseDown={keep} onClick={() => shift({ axis: "r", at: range.r1, count: nRows })} disabled={!formats} title={formats ? `Insert ${nRows > 1 ? `${nRows} rows` : "row"} above` : onlyMenu} aria-label="Insert row above">
                    <ArrowUpToLine className="size-4" />
                  </button>
                  <button type="button" className={tool} onMouseDown={keep} onClick={() => shift({ axis: "r", at: range.r2 + 1, count: nRows })} disabled={!formats} title={formats ? `Insert ${nRows > 1 ? `${nRows} rows` : "row"} below` : onlyMenu} aria-label="Insert row below">
                    <ArrowDownToLine className="size-4" />
                  </button>
                  <button type="button" className={tool} onMouseDown={keep} onClick={() => shift({ axis: "c", at: range.c1, count: nCols })} disabled={!formats} title={formats ? `Insert ${nCols > 1 ? `${nCols} columns` : "column"} left` : onlyMenu} aria-label="Insert column left">
                    <ArrowLeftToLine className="size-4" />
                  </button>
                  <button type="button" className={tool} onMouseDown={keep} onClick={() => shift({ axis: "c", at: range.c2 + 1, count: nCols })} disabled={!formats} title={formats ? `Insert ${nCols > 1 ? `${nCols} columns` : "column"} right` : onlyMenu} aria-label="Insert column right">
                    <ArrowRightToLine className="size-4" />
                  </button>
                </div>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    className={cn(tool, "hover:bg-red-100 hover:text-red-700")}
                    onMouseDown={keep}
                    onClick={() => shift({ axis: "c", at: range.c1, count: -nCols })}
                    disabled={!formats || nCols >= cols}
                    title={formats ? `Delete column${nCols > 1 ? "s" : ""} ${colName(range.c1)}${nCols > 1 ? `:${colName(range.c2)}` : ""}` : onlyMenu}
                    aria-label="Delete column"
                  >
                    <TableColumnsSplit className="size-4" />
                  </button>
                  <button
                    type="button"
                    className={cn(tool, "hover:bg-red-100 hover:text-red-700")}
                    onMouseDown={keep}
                    onClick={() => shift({ axis: "r", at: range.r1, count: -nRows })}
                    disabled={!formats}
                    title={formats ? `Delete row${nRows > 1 ? "s" : ""} ${range.r1}${nRows > 1 ? `:${range.r2}` : ""}` : onlyMenu}
                    aria-label="Delete row"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </div>
              </div>
            </RibbonGroup>
          }
        />
      </div>

      {/* Name box + formula bar */}
      <div className="flex items-center border-b border-[#d4d4d4] bg-white">
        <div className="w-20 shrink-0 border-r border-[#d4d4d4] px-2 py-1.5 text-center text-[12px] text-[#444]">{single ? selA : `${addr(range.c1, range.r1)}:${addr(range.c2, range.r2)}`}</div>
        <span className="px-2 text-[13px] text-[#777] italic">fx</span>
        <input
          aria-label="Formula bar"
          data-excel-cells
          value={barValue}
          onFocus={() => !editRef.current && setEditing({ value: raw(selA), via: "bar" })}
          onChange={(e) => setEditing({ value: e.target.value, via: "bar" })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              finishEdit(0, 1);
            } else if (e.key === "Escape") {
              setEditing(null);
              focusGrid();
            }
          }}
          onBlur={() => {
            if (editRef.current?.via === "bar") commitEdit();
          }}
          className="h-8 min-w-0 flex-1 px-1 text-[13px] outline-none"
        />
        {info?.(selA) ? <span className="mr-2 max-w-[45%] shrink-0 truncate rounded bg-[#fff7e6] px-1.5 py-0.5 text-[11px] text-[#8a5300]">{info(selA)}</span> : null}
        {selected?.f ? <span className="mr-2 shrink-0 rounded bg-[#e8f3ec] px-1.5 py-0.5 text-[11px] text-[#185c37]">formula</span> : null}
      </div>

      {/* The row numbers and column letters stay over the cells when scrolled, as in Excel: above the
          selection box (z-30) and the cell being typed in (z-40); `isolate` keeps it all inside the grid. */}
      <div ref={gridRef} tabIndex={0} data-excel-grid data-excel-cells onKeyDown={onKey} onPaste={onPaste} className={cn("scroll-thin relative isolate overflow-auto outline-none", fill ? "min-h-0 flex-1" : "max-h-[70vh]", painter && "cursor-copy [&_td]:cursor-copy")}>
        <table className="border-separate border-spacing-0" style={{ tableLayout: "fixed", width: ROW_HEAD + shownCols.reduce((s, d) => s + shownWidth(d), 0) }}>
          <colgroup>
            <col style={{ width: ROW_HEAD }} />
            {shownCols.map((d) => (
              <col key={d.rc ? `ref-${d.rc.label}` : d.c} style={{ width: shownWidth(d) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitEdit();
                  setAnchor({ c: cols - 1, r: rows });
                  setSel({ c: 0, r: 1 });
                  focusGrid();
                }}
                title="Select all"
                className="sticky top-0 left-0 z-[70] cursor-pointer border-r border-b border-[#c8c8c8] bg-[#f3f3f3]"
              />
              {shownCols.map(({ c, rc }, k) => {
                if (rc) {
                  // A reference column: dragged by its heading next to any column, only on the screen.
                  return (
                    <th
                      key={`ref-${rc.label}`}
                      draggable={Boolean(onMoveRefCol)}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", rc.label);
                        e.dataTransfer.effectAllowed = "move";
                        setDragRef(rc.label);
                      }}
                      onDragEnd={() => {
                        setDragRef(null);
                        setDropAt(null);
                      }}
                      onDragOver={(e) => {
                        if (!dragRef) return;
                        e.preventDefault();
                        setDropAt(c);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragRef && dragRef !== rc.label) onMoveRefCol?.(dragRef, c);
                        setDragRef(null);
                        setDropAt(null);
                      }}
                      onDoubleClick={() => onMoveRefCol?.(rc.label, null)}
                      title={onMoveRefCol ? `${rc.label}: drag it next to any column to compare (only on the screen, not in the Excel). Double-click: back to its place.` : rc.label}
                      className={cn(
                        "sticky top-0 z-[60] border-r border-b border-[#c8c8c8] bg-[#f1f5f9] py-1 text-center text-[11px] font-medium text-[#475569] italic",
                        onMoveRefCol && "cursor-grab active:cursor-grabbing",
                        dragRef === rc.label && "opacity-50",
                      )}
                    >
                      <span className="inline-flex items-center gap-0.5">
                        {onMoveRefCol ? <GripVertical className="size-3 shrink-0 text-[#94a3b8]" aria-hidden /> : null}
                        {rc.label}
                      </span>
                      <ColEdges k={k} can={canResize} onStart={startResize} onFit={fitWidth} />
                    </th>
                  );
                }
                const edge = dragRef && dropAt === c ? "inset 3px 0 0 #2563eb" : dragRef && dropAt === c + 1 ? "inset -3px 0 0 #2563eb" : undefined;
                return (
                  <th
                    key={c}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitEdit();
                      setAnchor({ c: e.shiftKey ? anchor.c : c, r: rows });
                      setSel({ c, r: 1 });
                      focusGrid();
                    }}
                    onDragOver={(e) => {
                      if (!dragRef) return;
                      e.preventDefault();
                      const box = e.currentTarget.getBoundingClientRect();
                      setDropAt(e.clientX < box.left + box.width / 2 ? c : c + 1);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const box = e.currentTarget.getBoundingClientRect();
                      if (dragRef) onMoveRefCol?.(dragRef, e.clientX < box.left + box.width / 2 ? c : c + 1);
                      setDragRef(null);
                      setDropAt(null);
                    }}
                    style={edge ? { boxShadow: edge } : undefined}
                    className={cn(
                      "sticky top-0 z-[60] cursor-pointer border-r border-b border-[#c8c8c8] bg-[#f3f3f3] py-1 text-center text-[12px] font-normal text-[#444]",
                      c >= range.c1 && c <= range.c2 && "bg-[#d3e7da] text-[#185c37]",
                    )}
                  >
                    {colName(c)}
                    <ColEdges k={k} can={canResize} onStart={startResize} onFit={fitWidth} />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, k) => {
              const r = k + 1;
              const h = rowPx(sheet.heights?.[String(r)] ?? fitPt.get(r));
              return (
                <tr key={r} style={{ height: h }}>
                  <th
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitEdit();
                      setAnchor({ c: cols - 1, r: e.shiftKey ? anchor.r : r });
                      setSel({ c: 0, r });
                      focusGrid();
                    }}
                    className={cn("sticky left-0 z-50 cursor-pointer border-r border-b border-[#c8c8c8] bg-[#f3f3f3] text-center text-[12px] font-normal text-[#444]", r >= range.r1 && r <= range.r2 && "bg-[#d3e7da] text-[#185c37]")}
                  >
                    {r}
                  </th>
                  {shownCols.map(({ c, rc }) => {
                    if (rc) return refCell(rc, c, r);
                    const w = widths[c];
                    const a = addr(c, r);
                    if (covered.has(a)) return null;
                    const span = spans.get(a);
                    const cell = sheet.cells[a];
                    const v = value(a);
                    // Typed in the fx bar: the cell shows it while it is typed, as in Excel (the user,
                    // 2026-12-08); Enter / Tab / clicking away saves it, Esc puts the cell back.
                    const live = a === selA && editing?.via === "bar" ? editing.value : null;
                    const numeric = live == null && typeof v === "number";
                    const shown = live ?? display(v, cell?.s?.fmt);
                    const css = cellCss(cell?.s, numeric);
                    const rEnd = r + (span?.rs ?? 1) - 1;
                    const cEnd = c + (span?.cs ?? 1) - 1;
                    const isSel = a === selA;
                    const inRange = r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2;
                    const bt = cell?.s?.bt;
                    const bl = cell?.s?.bl;
                    const bb = span ? (sheet.cells[addr(c, rEnd)]?.s?.bb ?? cell?.s?.bb) : cell?.s?.bb;
                    const br = span ? (sheet.cells[addr(cEnd, r)]?.s?.br ?? cell?.s?.br) : cell?.s?.br;
                    const aboveB = edgeAt(c, r - 1, "b");
                    const leftB = edgeAt(c - 1, r, "r");
                    const belowT = edgeAt(c, rEnd + 1, "t");
                    const rightL = edgeAt(cEnd + 1, r, "l");
                    const shadows: string[] = [];
                    if (!inRange && mark?.(a)) shadows.push("inset 0 0 0 1px #ef4444");
                    if (bt && (bt !== "thin" || !aboveB)) shadows.push(...edgeShadows("t", bt));
                    if (bl && (bl !== "thin" || !leftB)) shadows.push(...edgeShadows("l", bl));
                    if (bb) shadows.push(...edgeShadows("b", bb));
                    else if (!belowT) shadows.push("inset 0 -1px 0 #e3e3e3");
                    if (br) shadows.push(...edgeShadows("r", br));
                    else if (!rightL) shadows.push("inset -1px 0 0 #e3e3e3");
                    const pad = cell?.s?.indent ? 4 + cell.s.indent * 9 : undefined;
                    // Left-aligned text runs on over the empty cells to its right, as in Excel.
                    const cellW = span ? shownCols.filter((d) => (d.rc ? d.c > c && d.c <= cEnd : d.c >= c && d.c <= cEnd)).reduce((s, d) => s + shownWidth(d), 0) : w;
                    let room = cellW;
                    if (!span && shown && !numeric && (css.textAlign === "left" || !css.textAlign) && !cell?.s?.wrap) {
                      for (let n = c + 1; n < cols && n < c + 8; n++) {
                        const na = addr(n, r);
                        // Not over a reference column standing between the two.
                        if (refsBefore.has(n) || covered.has(na) || spans.has(na) || display(value(na)) !== "") break;
                        room += widths[n];
                      }
                    }
                    const selTop = r === 1 ? 0 : -1;
                    const selLeft = c === 0 ? 0 : -1;
                    return (
                      <td
                        key={c}
                        data-a={a}
                        colSpan={span ? span.cs + refsInside(c, cEnd) : undefined}
                        rowSpan={span?.rs}
                        onMouseDown={(e) => {
                          // A click in the cell being typed in moves the caret, nothing else.
                          if (e.button !== 0 || e.target instanceof HTMLInputElement) return;
                          commitEdit();
                          select({ c, r }, e.shiftKey);
                          drag.current = true;
                          focusGrid();
                        }}
                        onMouseEnter={() => {
                          if (drag.current) select({ c, r }, true);
                        }}
                        onDoubleClick={() => setEditing({ value: raw(a), via: "cell" })}
                        onContextMenu={(e) => {
                          const items = menu?.({ c, r }) ?? [];
                          if (!items.length) return;
                          e.preventDefault();
                          select({ c, r });
                          setCtx({ x: Math.min(e.clientX, window.innerWidth - 240), y: Math.min(e.clientY, window.innerHeight - 40 * items.length - 16), items });
                        }}
                        className="relative p-0 align-bottom"
                        style={{
                          ...css,
                          padding: 0,
                          background: inRange && !isSel ? "rgba(33,115,70,0.10)" : mark?.(a) ? "#fde2e2" : css.background,
                          boxShadow: shadows.length ? shadows.join(", ") : undefined,
                        }}
                      >
                        {isSel && editing?.via === "cell" ? (
                          <input
                            autoFocus
                            data-cell-editor
                            autoComplete="off"
                            aria-label={`Cell ${a}`}
                            value={editing.value}
                            onChange={(e) => setEditing({ value: e.target.value, via: "cell" })}
                            onKeyDown={(e) => {
                              if (suggestKey(e)) {
                                e.preventDefault();
                                e.stopPropagation();
                                return;
                              }
                              if (e.key === "Enter") {
                                e.preventDefault();
                                finishEdit(0, e.shiftKey ? -1 : 1);
                              } else if (e.key === "Tab") {
                                e.preventDefault();
                                finishEdit(e.shiftKey ? -1 : 1, 0);
                              } else if (e.key === "Escape") {
                                setEditing(null);
                                focusGrid();
                              }
                            }}
                            onBlur={commitEdit}
                            className="absolute z-40 bg-white px-1 outline-none"
                            style={{
                              ...css,
                              top: selTop,
                              left: selLeft,
                              width: selLeft ? "calc(100% + 1px)" : "100%",
                              height: selTop ? "calc(100% + 1px)" : "100%",
                              background: "#fff",
                              border: `2px solid ${ACCENT}`,
                            }}
                          />
                        ) : (
                          <>
                            <div
                              className={cn("pointer-events-none absolute inset-y-0 left-0 flex items-center overflow-hidden px-1", cell?.s?.wrap ? "whitespace-normal" : "whitespace-nowrap", live == null && isErr(v) && "text-red-600")}
                              style={{
                                width: room > cellW ? room : "100%",
                                lineHeight: cell?.s?.wrap ? 1.15 : 1,
                                zIndex: room > cellW ? 1 : undefined,
                                justifyContent: css.textAlign === "right" ? "flex-end" : css.textAlign === "center" ? "center" : "flex-start",
                                alignItems: cell?.s?.v === "top" ? "flex-start" : cell?.s?.v === "bottom" ? "flex-end" : "center",
                                textDecorationLine: css.textDecorationLine,
                                textDecorationStyle: css.textDecorationStyle,
                                paddingLeft: pad && css.textAlign !== "right" ? pad : undefined,
                                paddingRight: pad && css.textAlign === "right" ? pad : undefined,
                              }}
                            >
                              {cell?.s?.rot != null && shown ? <span style={rotStyle(cell.s.rot)}>{shown}</span> : shown}
                            </div>
                            {inRange && (r === range.r1 || rEnd === range.r2 || c === range.c1 || cEnd === range.c2) ? (
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute z-30"
                                style={{
                                  top: r === range.r1 ? selTop : 0,
                                  left: c === range.c1 ? selLeft : 0,
                                  right: 0,
                                  bottom: 0,
                                  borderTop: r === range.r1 ? `2px solid ${ACCENT}` : undefined,
                                  borderBottom: rEnd === range.r2 ? `2px solid ${ACCENT}` : undefined,
                                  borderLeft: c === range.c1 ? `2px solid ${ACCENT}` : undefined,
                                  borderRight: cEnd === range.c2 ? `2px solid ${ACCENT}` : undefined,
                                }}
                              >
                                {rEnd === range.r2 && cEnd === range.c2 ? (
                                  <span className="absolute -right-[3px] -bottom-[3px] size-[7px] border border-white bg-[#217346]" />
                                ) : null}
                              </div>
                            ) : null}
                            {isSel && noteNow ? <CellNoteCard note={noteNow} flip={cEnd >= cols - 3} /> : null}
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {typeof tabs === "function" ? tabs(status) : tabs}
      {suggestOpen && suggestPos ? (
        <ItemSuggestList
          items={suggest.items}
          loading={suggest.loading}
          failed={suggest.failed}
          active={suggestState.active}
          style={{ ...suggestPos, ...FONT }}
          onHover={(i) => setSuggestState({ ...suggestState, active: i })}
          onPick={pickSuggestion}
        />
      ) : null}
      {ctx ? (
        <div className="fixed z-50 min-w-52 rounded-md border border-[#c8c8c8] bg-white py-1 text-[13px] shadow-lg" style={{ left: ctx.x, top: ctx.y, ...FONT }} onMouseDown={(e) => e.stopPropagation()}>
          {ctx.items.map((m) => (
            <button
              key={m.label}
              type="button"
              onClick={() => {
                setCtx(null);
                m.run();
                focusGrid();
              }}
              className={cn("block w-full px-3 py-1.5 text-left hover:bg-[#e8f3ec]", m.danger && "text-red-600 hover:bg-red-50")}
            >
              {m.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
