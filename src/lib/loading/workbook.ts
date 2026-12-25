/**
 * The loading's invoice sheets as a small Excel workbook (Performa, ACT INV, INVOICE, Packing
 * List, C.O): cells with values or formulas, styles, merged cells, column widths. The user types
 * into the cells on the screen as in Excel; the formulas are worked out here (SUM, ROUND, TEXT, IF
 * ..., references to other sheets) and written to the downloaded file as formulas.
 *
 * Sheet1 (the item sheet) is not stored here: it is made from the loading's items. Formulas reach
 * it like any sheet (Sheet1!F47) or through its totals, which stay right when lines are added:
 * Sheet1!@AMOUNT, Sheet1!@QTY, Sheet1!@KG.
 */

export type Border = "thin" | "double" | "medium";
export type CellStyle = {
  font?: string;
  size?: number;
  b?: boolean;
  i?: boolean;
  /** true = single underline. */
  u?: boolean | "double";
  color?: string;
  fill?: string;
  h?: "left" | "center" | "right";
  v?: "top" | "middle" | "bottom";
  wrap?: boolean;
  /** Indent level (Excel's Increase Indent), 1-15. */
  indent?: number;
  /** Degrees counter-clockwise, or "v" = stacked (Excel's Orientation). */
  rot?: 45 | -45 | 90 | -90 | "v";
  fmt?: string;
  bt?: Border;
  bb?: Border;
  bl?: Border;
  br?: Border;
};

/** A cell: a typed value, or a formula ("=E16*0.02"). */
export type WbCell = { v?: string | number | null; f?: string; s?: CellStyle };

export type WbSheet = {
  name: string;
  /** Column widths in Excel units (characters), A first. */
  widths: number[];
  /** Row heights in points, by row number. */
  heights?: Record<string, number>;
  /** "A1:E1" */
  merges: string[];
  cells: Record<string, WbCell>;
  /** Rows / columns shown on the screen. */
  rows: number;
  cols: number;
};

/**
 * `increasePct`: the INVOICE's price increase typed in the Increase % box (null / missing = the
 * average of the others); `linePct`: a line's own % typed in its Diff % (by line key). Saved with
 * the sheets; the editor keeps them on its own while editing.
 */
export type Workbook = { sheets: WbSheet[]; increasePct?: number | null; linePct?: Record<string, number> };

export type Err = { error: string };
export type Value = number | string | boolean | null | Err;
export const isErr = (v: unknown): v is Err => typeof v === "object" && v != null && "error" in v;

// ---------------------------------------------------------------- addresses

export const colName = (n: number) => {
  let s = "";
  let x = n + 1;
  while (x > 0) {
    const m = (x - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
};
export const colIndex = (letters: string) => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
export const addr = (c: number, r: number) => `${colName(c)}${r}`;
export function parseAddr(a: string): { c: number; r: number } | null {
  const m = a.replace(/\$/g, "").toUpperCase().match(/^([A-Z]{1,3})(\d{1,6})$/);
  return m ? { c: colIndex(m[1]), r: Number(m[2]) } : null;
}
export function parseRange(a: string) {
  const [x, y] = a.split(":");
  const p = parseAddr(x);
  const q = parseAddr(y ?? x);
  if (!p || !q) return null;
  return { c1: Math.min(p.c, q.c), r1: Math.min(p.r, q.r), c2: Math.max(p.c, q.c), r2: Math.max(p.r, q.r) };
}

// ---------------------------------------------------------------- the formula reader

type Tok =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "ref"; sheet: string | null; ref: string }
  | { t: "fn"; v: string }
  | { t: "name"; v: string }
  | { t: "op"; v: string };

const REF = String.raw`\$?[A-Za-z]{1,3}\$?\d{1,6}(?::\$?[A-Za-z]{1,3}\$?\d{1,6})?`;
const SHEET_REF = new RegExp(String.raw`^(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!(${REF}|@[A-Za-z]+)`);
const PLAIN_REF = new RegExp(`^(${REF})(?![A-Za-z0-9_(])`);

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // A reference to rows or columns that were deleted.
    if (/^(?:'(?:[^']|'')+'!|[A-Za-z_][A-Za-z0-9_.]*!)?#REF!/.test(rest)) throw new Error("#REF!");
    if (ch === '"') {
      let j = i + 1;
      let s = "";
      while (j < src.length) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            s += '"';
            j += 2;
            continue;
          }
          break;
        }
        s += src[j++];
      }
      if (j >= src.length) throw new Error("#VALUE!");
      out.push({ t: "str", v: s });
      i = j + 1;
      continue;
    }
    let m = rest.match(/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i);
    if (m) {
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    m = rest.match(SHEET_REF);
    if (m) {
      out.push({ t: "ref", sheet: (m[1] ?? m[2]).replace(/''/g, "'"), ref: m[3] });
      i += m[0].length;
      continue;
    }
    m = rest.match(PLAIN_REF);
    if (m) {
      out.push({ t: "ref", sheet: null, ref: m[1] });
      i += m[0].length;
      continue;
    }
    m = rest.match(/^([A-Za-z_][A-Za-z0-9_.]*)\s*\(/);
    if (m) {
      out.push({ t: "fn", v: m[1].toUpperCase() });
      i += m[0].length;
      continue;
    }
    m = rest.match(/^[A-Za-z_][A-Za-z0-9_.]*/);
    if (m) {
      out.push({ t: "name", v: m[0].toUpperCase() });
      i += m[0].length;
      continue;
    }
    m = rest.match(/^(<=|>=|<>|[-+*/^&=<>(),%:])/);
    if (m) {
      out.push({ t: "op", v: m[0] });
      i += m[0].length;
      continue;
    }
    throw new Error("#NAME?");
  }
  return out;
}

/**
 * The formula with each cell reference rewritten by `fn` (its sheet as written, or null, and the
 * reference: "E16", "$H$20", "E16:E38"). Text in quotes, numbers, names and Sheet1!@AMOUNT stay.
 */
export function mapRefs(formula: string, fn: (sheet: string | null, ref: string) => string): string {
  let out = "";
  let i = 0;
  while (i < formula.length) {
    const rest = formula.slice(i);
    if (formula[i] === '"') {
      let j = i + 1;
      while (j < formula.length) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      out += formula.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    let m = rest.match(/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i);
    if (m) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    m = rest.match(SHEET_REF);
    if (m) {
      const prefix = m[0].slice(0, m[0].length - m[3].length);
      out += prefix + (m[3].startsWith("@") ? m[3] : fn((m[1] ?? m[2]).replace(/''/g, "'"), m[3]));
      i += m[0].length;
      continue;
    }
    m = rest.match(PLAIN_REF);
    if (m) {
      out += fn(null, m[1]);
      i += m[0].length;
      continue;
    }
    m = rest.match(/^[A-Za-z_][A-Za-z0-9_.]*/);
    const step = m ? m[0].length : 1;
    out += rest.slice(0, step);
    i += step;
  }
  return out;
}

type Getter = (sheet: string | null, ref: string) => Value | Value[];

const num = (v: Value): number => {
  if (isErr(v)) throw new Error(v.error);
  if (v == null || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(String(v).replace(/,/g, ""));
  if (!Number.isFinite(n)) throw new Error("#VALUE!");
  return n;
};
const str = (v: Value): string => {
  if (isErr(v)) throw new Error(v.error);
  if (v == null) return "";
  if (typeof v === "number") return String(Math.round(v * 1e10) / 1e10);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return v;
};
const flat = (vs: (Value | Value[])[]) => vs.flatMap((v) => (Array.isArray(v) ? v : [v]));
const round = (x: number, d: number) => {
  const f = 10 ** d;
  // On 15 digits, as Excel counts: 192806.00499999998 is 192806.005, so 192,806.01.
  return (Math.sign(x) * Math.round(Number((Math.abs(x) * f).toPrecision(15)))) / f;
};

/** TEXT(value, format) for the formats an invoice uses: "0", "0.00", "#,##0.00", "d-mmm-yy". */
export function textFormat(v: Value, fmt: string): string {
  if (/mmm/i.test(fmt) && typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return formatDate(v);
  if (typeof v !== "number" && !(typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))) return str(v);
  const n = num(v);
  const dec = (fmt.split(".")[1] ?? "").replace(/[^0#]/g, "").length;
  const grouped = /#,##|0,0/.test(fmt);
  const out = round(Math.abs(n), dec).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: grouped });
  return (n < 0 && round(Math.abs(n), dec) !== 0 ? "-" : "") + out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const formatDate = (iso: string) => `${Number(iso.slice(8, 10))}-${MONTHS[Number(iso.slice(5, 7)) - 1] ?? "?"}-${iso.slice(2, 4)}`;

const FUNCS: Record<string, (args: (Value | Value[])[]) => Value> = {
  SUM: (a) => flat(a).reduce<number>((s, v) => s + (typeof v === "number" ? v : isErr(v) ? num(v) : 0), 0),
  MIN: (a) => Math.min(...flat(a).filter((v): v is number => typeof v === "number")),
  MAX: (a) => Math.max(...flat(a).filter((v): v is number => typeof v === "number")),
  ROUND: (a) => round(num(a[0] as Value), num((a[1] ?? 0) as Value)),
  ROUNDUP: (a) => {
    const f = 10 ** num((a[1] ?? 0) as Value);
    const x = num(a[0] as Value);
    return (Math.sign(x) * Math.ceil(Math.abs(x) * f - 1e-9)) / f;
  },
  ROUNDDOWN: (a) => {
    const f = 10 ** num((a[1] ?? 0) as Value);
    const x = num(a[0] as Value);
    return (Math.sign(x) * Math.floor(Math.abs(x) * f + 1e-9)) / f;
  },
  INT: (a) => Math.floor(num(a[0] as Value)),
  ABS: (a) => Math.abs(num(a[0] as Value)),
  TEXT: (a) => textFormat(a[0] as Value, str(a[1] as Value)),
  IF: (a) => {
    const c = a[0] as Value;
    const yes = typeof c === "string" ? c !== "" : Boolean(num(c));
    return (yes ? (a[1] ?? true) : (a[2] ?? false)) as Value;
  },
  CONCATENATE: (a) => flat(a).map(str).join(""),
  UPPER: (a) => str(a[0] as Value).toUpperCase(),
  LOWER: (a) => str(a[0] as Value).toLowerCase(),
  // As Excel: spaces at the ends off, several inside as one (the Performa's Delivery uses it).
  TRIM: (a) => str(a[0] as Value).replace(/ +/g, " ").replace(/^ | $/g, ""),
  LEN: (a) => str(a[0] as Value).length,
  LEFT: (a) => str(a[0] as Value).slice(0, Math.max(0, a.length > 1 ? num(a[1] as Value) : 1)),
  RIGHT: (a) => {
    const n = Math.max(0, a.length > 1 ? num(a[1] as Value) : 1);
    return n ? str(a[0] as Value).slice(-n) : "";
  },
  MID: (a) => str(a[0] as Value).slice(Math.max(0, num(a[1] as Value) - 1), Math.max(0, num(a[1] as Value) - 1) + Math.max(0, num(a[2] as Value))),
  SUBSTITUTE: (a) => (str(a[1] as Value) ? str(a[0] as Value).split(str(a[1] as Value)).join(str(a[2] as Value)) : str(a[0] as Value)),
  COUNT: (a) => flat(a).filter((v) => typeof v === "number").length,
  COUNTA: (a) => flat(a).filter((v) => v != null).length,
  AVERAGE: (a) => {
    const n = flat(a).filter((v): v is number => typeof v === "number");
    if (!n.length) throw new Error("#DIV/0!");
    return n.reduce((s, v) => s + v, 0) / n.length;
  },
  NOT: (a) => !num(a[0] as Value),
  AND: (a) => flat(a).every((v) => Boolean(num(v))),
  OR: (a) => flat(a).some((v) => Boolean(num(v))),
};

/** Works out a formula ("=SUM(E16:E38)") with `get` giving the cells it refers to. */
export function evaluateFormula(formula: string, get: Getter): Value {
  try {
    const toks = tokenize(formula.replace(/^=/, ""));
    let p = 0;
    const peek = () => toks[p];
    const isOp = (v: string) => toks[p]?.t === "op" && (toks[p] as { v: string }).v === v;
    const take = (v: string) => {
      if (!isOp(v)) throw new Error("#VALUE!");
      p++;
    };

    const primary = (asArg = false): Value | Value[] => {
      const t = peek();
      if (!t) throw new Error("#VALUE!");
      p++;
      if (t.t === "num") return t.v;
      if (t.t === "str") return t.v;
      if (t.t === "ref") {
        const v = get(t.sheet, t.ref);
        if (Array.isArray(v) && !asArg) return v.length === 1 ? v[0] : { error: "#VALUE!" };
        return v;
      }
      if (t.t === "name") {
        if (t.v === "TRUE") return true;
        if (t.v === "FALSE") return false;
        throw new Error("#NAME?");
      }
      if (t.t === "fn") {
        const fn = FUNCS[t.v];
        if (!fn) throw new Error("#NAME?");
        const args: (Value | Value[])[] = [];
        if (!isOp(")")) {
          for (;;) {
            args.push(isOp(",") || isOp(")") ? null : comparison(true));
            if (isOp(",")) {
              p++;
              continue;
            }
            break;
          }
        }
        take(")");
        // IF picks its branch after both were read (the formulas here have no side effects).
        return fn(args);
      }
      if (t.t === "op" && t.v === "(") {
        const v = comparison();
        take(")");
        return v;
      }
      if (t.t === "op" && (t.v === "-" || t.v === "+")) {
        const v = unary() as Value;
        return t.v === "-" ? -num(v) : num(v);
      }
      throw new Error("#VALUE!");
    };
    const postfix = (asArg = false): Value | Value[] => {
      let v = primary(asArg);
      while (isOp("%")) {
        p++;
        v = num(v as Value) / 100;
      }
      return v;
    };
    const unary = (asArg = false): Value | Value[] => {
      if (isOp("-")) {
        p++;
        return -num(unary() as Value);
      }
      if (isOp("+")) {
        p++;
        return num(unary() as Value);
      }
      return power(asArg);
    };
    const power = (asArg = false): Value | Value[] => {
      let v = postfix(asArg);
      while (isOp("^")) {
        p++;
        v = num(v as Value) ** num(postfix() as Value);
      }
      return v;
    };
    const term = (asArg = false): Value | Value[] => {
      let v = unary(asArg);
      while (isOp("*") || isOp("/")) {
        const op = (toks[p++] as { v: string }).v;
        const r = num(unary() as Value);
        if (op === "/" && r === 0) throw new Error("#DIV/0!");
        v = op === "*" ? num(v as Value) * r : num(v as Value) / r;
      }
      return v;
    };
    const additive = (asArg = false): Value | Value[] => {
      let v = term(asArg);
      while (isOp("+") || isOp("-")) {
        const op = (toks[p++] as { v: string }).v;
        const r = num(term() as Value);
        v = op === "+" ? num(v as Value) + r : num(v as Value) - r;
      }
      return v;
    };
    const concat = (asArg = false): Value | Value[] => {
      let v = additive(asArg);
      while (isOp("&")) {
        p++;
        v = str(v as Value) + str(additive() as Value);
      }
      return v;
    };
    const comparison = (asArg = false): Value | Value[] => {
      let v = concat(asArg);
      while (["=", "<>", "<", ">", "<=", ">="].some(isOp)) {
        const op = (toks[p++] as { v: string }).v;
        let r = concat() as Value;
        let l = v as Value;
        if (isErr(l)) throw new Error(l.error);
        if (isErr(r)) throw new Error(r.error);
        // As Excel: an empty cell is 0 next to a number and "" next to text; a number is never equal to text.
        if (l == null) l = typeof r === "number" ? 0 : typeof r === "boolean" ? false : "";
        if (r == null) r = typeof l === "number" ? 0 : typeof l === "boolean" ? false : "";
        const rank = (x: Value) => (typeof x === "number" ? 0 : typeof x === "string" ? 1 : 2);
        const cmp =
          rank(l) !== rank(r)
            ? rank(l) - rank(r)
            : typeof l === "string"
              ? l.toLowerCase().localeCompare(String(r).toLowerCase())
              : Number(l) - Number(r);
        v = op === "=" ? cmp === 0 : op === "<>" ? cmp !== 0 : op === "<" ? cmp < 0 : op === ">" ? cmp > 0 : op === "<=" ? cmp <= 0 : cmp >= 0;
      }
      return v;
    };

    const v = comparison();
    if (p < toks.length) throw new Error("#VALUE!");
    if (Array.isArray(v)) return v.length === 1 ? v[0] : { error: "#VALUE!" };
    return v;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "#VALUE!";
    return { error: msg.startsWith("#") ? msg : "#VALUE!" };
  }
}

// ---------------------------------------------------------------- the workbook

/** Sheet1 made from the items: its cells and where its totals are. */
export type VirtualSheet = { name: string; get: (addr: string) => Value; names: Record<string, string> };

/** "Sheet1!@AMOUNT" -> "Sheet1!F47" (what Excel gets, and what the formula bar shows). */
export function resolveNames(formula: string, virtual: VirtualSheet[]): string {
  return formula.replace(/(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!@([A-Za-z]+)/g, (all, q: string | undefined, plain: string | undefined, name: string) => {
    const sheet = (q ?? plain ?? "").replace(/''/g, "'");
    const vs = virtual.find((s) => s.name.toLowerCase() === sheet.toLowerCase());
    const at = vs?.names[name.toUpperCase()];
    return at ? `${all.slice(0, all.indexOf("!"))}!${at}` : all;
  });
}

/**
 * Every cell's value: typed values as they are, formulas worked out (each once; a formula that
 * reaches itself gives #CIRC!).
 */
export function evaluate(wb: Workbook, virtual: VirtualSheet[] = []) {
  const memo = new Map<string, Value>();
  const busy = new Set<string>();
  const sheetOf = (name: string | null, from: WbSheet) => (name == null ? from : wb.sheets.find((s) => s.name.toLowerCase() === name.toLowerCase()));

  const valueAt = (sheet: WbSheet, a: string): Value => {
    const key = `${sheet.name}!${a}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const cell = sheet.cells[a];
    if (!cell) return null;
    if (!cell.f) return cell.v ?? null;
    if (busy.has(key)) return { error: "#CIRC!" };
    busy.add(key);
    const v = evaluateFormula(cell.f, (name, ref) => get(sheet, name, ref));
    busy.delete(key);
    memo.set(key, v);
    return v;
  };

  const get = (from: WbSheet, name: string | null, ref: string): Value | Value[] => {
    const vs = name ? virtual.find((s) => s.name.toLowerCase() === name.toLowerCase()) : undefined;
    if (vs) {
      if (ref.startsWith("@")) {
        const at = vs.names[ref.slice(1).toUpperCase()];
        return at ? vs.get(at) : { error: "#REF!" };
      }
      const rg = parseRange(ref);
      if (!rg) return { error: "#REF!" };
      const out: Value[] = [];
      for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) out.push(vs.get(addr(c, r)));
      return ref.includes(":") ? out : out[0];
    }
    const sheet = sheetOf(name, from);
    if (!sheet) return { error: "#REF!" };
    const rg = parseRange(ref);
    if (!rg) return { error: "#REF!" };
    if (!ref.includes(":")) return valueAt(sheet, addr(rg.c1, rg.r1));
    const out: Value[] = [];
    for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) out.push(valueAt(sheet, addr(c, r)));
    return out;
  };

  return (sheetName: string, a: string): Value => {
    const sheet = wb.sheets.find((s) => s.name === sheetName);
    return sheet ? valueAt(sheet, a) : null;
  };
}

/** What a cell shows: its number in the cell's format, a date as d-mmm-yy, an error as #REF! etc. */
export function display(v: Value, fmt?: string): string {
  if (v == null) return "";
  if (isErr(v)) return v.error;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") return fmt && /mmm/i.test(fmt) && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDate(v) : v;
  if (!fmt || fmt === "General") return String(Math.round(v * 1e9) / 1e9);
  const body = fmt.split(";")[0];
  // The currency sign in front of the number: "￥"#,##0.00, "$"#,##0 (总货值 on the China files).
  const yuan = /^[^0#?]*?([$￥¥€£₹])/.exec(body)?.[1] ?? (fmt.includes("￥") ? "￥" : "");
  const dec = /0\.(0+)/.exec(body)?.[1].length ?? 0;
  const grouped = /#,##/.test(body);
  // An accounting format shows 0 as "-", as the downloaded file does: _("$"* "-"??_).
  if (v === 0 && /"-"/.test(fmt.split(";")[2] ?? "")) return `${yuan}${yuan ? " " : ""}-`;
  const text = round(Math.abs(v), dec).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: grouped });
  if (v < 0 && round(Math.abs(v), dec) !== 0) return /\\?\(.*[0#].*\)/.test(fmt.split(";")[1] ?? "") ? `${yuan}(${text})` : `-${yuan}${text}`;
  return `${yuan}${text}`;
}

/** What was typed in a cell, read the way Excel reads it: "=…" formula, a number, or text. */
export function typedCell(text: string, old?: WbCell): WbCell | null {
  const s = text.trim() === "" ? "" : text;
  if (s === "") return old?.s ? { s: old.s } : null;
  if (s.startsWith("=") && s.length > 1) return { f: s, s: old?.s };
  const n = s.replace(/,/g, "");
  if (/^-?(\d+\.?\d*|\.\d+)$/.test(n)) return { v: Number(n), s: old?.s };
  return { v: s, s: old?.s };
}

/** The merged area a cell belongs to (its top-left cell first). */
export function mergeAt(sheet: WbSheet, c: number, r: number) {
  for (const m of sheet.merges) {
    const rg = parseRange(m);
    if (rg && c >= rg.c1 && c <= rg.c2 && r >= rg.r1 && r <= rg.r2) return rg;
  }
  return null;
}

/** "Sheet1!F47" typed back to "Sheet1!@AMOUNT" when F47 is Sheet1's total (so it follows new lines). */
export function unresolveNames(formula: string, virtual: VirtualSheet[]): string {
  let out = formula;
  for (const vs of virtual) {
    for (const [name, at] of Object.entries(vs.names)) {
      const m = parseAddr(at);
      if (!m) continue;
      const sheet = vs.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`('${sheet}'|${sheet})!\\$?${colName(m.c)}\\$?${m.r}(?![0-9:])`, "gi");
      out = out.replace(re, `${vs.name}!@${name}`);
    }
  }
  return out;
}
