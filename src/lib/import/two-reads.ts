import { kindOf } from "./ai-checks";
import { normalizeName, pipeSize, type ImportRow } from "./match";

/**
 * Two readings of one document set side by side, line by line: a scan or photo copied cell by cell
 * by one AI model and read by another, or a letter read by the rules and by the AI. Where both say
 * the same, a line is as sure as it was. Where they differ (another quantity, another item, a line
 * only one of them has) it is red and says what the other read: one reading alone can be wrong
 * without a word (the user, 2026-12-24: "make that 100% accurate").
 */

/** The same line in both readings; null: the other one doesn't have it. */
export type Pair = { a: number | null; b: number | null };

/** The item a line asks for, however each reading wrote it. */
type Asked = { id: string | null; name: string; words: string; size: ReturnType<typeof pipeSize>; kind: string | null; numbers: string; length: string; grade: string };
/** What stands beside the size and says which item it is: the class (MEDIUM is B, HEAVY is C) and seamless or not. */
function gradeOf(row: ImportRow): string {
  const t = `${row.note ?? ""} ${row.text}`.toUpperCase();
  const cls = t.match(/\b([A-D])[\s-]*CLASS\b/)?.[1] ?? t.match(/\bCLASS[\s-]*([A-D])\b/)?.[1] ?? (/\bMEDIUM\b/.test(t) ? "B" : /\bHEAVY\b/.test(t) ? "C" : "");
  const seam = t.match(/\b(NOT\s+|NON[\s-]*|SEMI[\s-]*)?(?:SEAMLESS|SMLS)\b/);
  return `${cls}/${seam ? (seam[1] ?? "").trim().slice(0, 1) + "S" : ""}`;
}
function askedBy(row: ImportRow): Asked {
  // CONCENTRIC is in the name in one reading and beside it in the other.
  const centric = /CENTRIC/i.test(row.length ?? "");
  const text = [row.read ?? row.text, centric ? row.length : ""].filter(Boolean).join(" ");
  const name = normalizeName(text);
  return {
    id: row.status === "matched" ? (row.matches[0]?.item.id ?? null) : null,
    name,
    words: wordsOf(text),
    size: pipeSize(name),
    kind: kindOf(text, true),
    numbers: (name.match(/\d+(?:\.\d+)?/g) ?? []).sort().join(" "),
    length: centric ? "" : normalizeName(row.length ?? ""),
    grade: gradeOf(row),
  };
}

const sameWall = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? a == b : Math.abs(a - b) <= 0.001);
/**
 * The words, each once and in any order: "SEAMLESS ELBOW" under the heading SEAMLESS says it twice in one
 * reading only. Seamless itself is compared by gradeOf, however it is written (SMLS).
 */
const wordsOf = (s: string) => [...new Set(s.toUpperCase().split(/[^A-Z0-9.]+/).filter((w) => w && !/^(?:SEAMLESS|SMLS)$/.test(w)))].sort().join(" ");
/** What a name says after its size and wall, without what is compared by itself (the kind, seamless) and without a word said twice. */
const restOf = (rest: string) =>
  normalizeName(rest)
    .replace(/REDUCERS?|SEAMLESS|SMLS/g, "")
    .replace(/(CONCENTRIC|ECCENTRIC)(?:X?\1)+/g, "$1")
    .replace(/X{2,}/g, "X")
    .replace(/X$/, "");
function sameItem(a: Asked, b: Asked): boolean {
  // "190MM" and "300MM" are two items, whatever else agrees; one of them saying nothing is no difference.
  if (a.length && b.length && a.length !== b.length) return false;
  if (a.id && b.id) return a.id === b.id;
  if (a.grade !== b.grade) return false;
  if (a.name === b.name || a.words === b.words) return true;
  if (a.kind !== b.kind) return false;
  if (a.size && b.size) return a.size.key === b.size.key && sameWall(a.size.wall, b.size.wall) && restOf(a.size.rest) === restOf(b.size.rest);
  return a.numbers !== "" && a.numbers === b.numbers;
}

/** The lines of two readings paired in their order, so that as much as possible agrees. */
export function alignRows(a: ImportRow[], b: ImportRow[]): Pair[] {
  const A = a.map(askedBy);
  const B = b.map(askedBy);
  const value = (i: number, j: number) => {
    const qty = a[i].qty === b[j].qty;
    if (sameItem(A[i], B[j])) return qty ? 4 : 2;
    // One figure of the item read differently: the same pieces, and the same pipe size or kind of fitting.
    return qty && a[i].qty != null && (A[i].kind === B[j].kind || (A[i].size != null && A[i].size!.key === B[j].size?.key)) ? 1.5 : 0;
  };
  const best = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1));
  const values = a.map((_, i) => b.map((_, j) => value(i, j)));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], values[i][j] ? values[i][j] + best[i + 1][j + 1] : 0);
  const pairs: Pair[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && values[i][j] && best[i][j] === values[i][j] + best[i + 1][j + 1]) pairs.push({ a: i++, b: j++ });
    else if (i < a.length && (j >= b.length || best[i][j] === best[i + 1][j])) pairs.push({ a: i++, b: null });
    else pairs.push({ a: null, b: j++ });
  }
  return pairs;
}

const pieces = (rows: ImportRow[]) => rows.reduce((n, r) => n + (r.qty ?? 0), 0);
const said = (n: number | null) => (n == null ? "nothing" : n.toLocaleString("en-US"));

/**
 * One list out of two readings: `a`'s lines (the one that knows the file's table), each difference
 * marked. `total`: the pieces the file's own total gives; the reading that adds up to it has the
 * quantities and the lines right. `differs`: how many lines are marked.
 */
export function settleRows(a: ImportRow[], b: ImportRow[], pairs: Pair[], total?: number): { rows: ImportRow[]; differs: number } {
  const right = total == null ? null : pieces(a) === total ? "a" : pieces(b) === total ? "b" : null;
  let differs = 0;
  const doubt = (row: ImportRow, why: string): ImportRow => {
    differs++;
    return { ...row, status: row.matches.length ? "check" : row.status, issues: [...row.issues.filter((x) => x !== "read"), "read"], why };
  };
  const rows = pairs.flatMap((p): ImportRow[] => {
    if (p.a == null || p.b == null) {
      const row = p.a != null ? a[p.a] : b[p.b!];
      if (right) return right === (p.a != null ? "a" : "b") ? [row] : [];
      return [doubt(row, "Only one of two readings found this line: check it against the file.")];
    }
    const [x, y] = [a[p.a], b[p.b]];
    let row = x;
    if (x.qty !== y.qty) {
      if (right === "b") row = { ...x, qty: y.qty, issues: x.issues.filter((k) => !k.startsWith("qty")), qtyWhy: undefined };
      else if (!right) {
        differs++;
        row = {
          ...x,
          qty: x.qty ?? y.qty,
          issues: [...x.issues.filter((k) => !k.startsWith("qty")), "qty-unclear"],
          qtyWhy: `Read as ${said(x.qty)} and, the second time, as ${said(y.qty)}: check it.`,
        };
      }
    }
    if (!sameItem(askedBy(x), askedBy(y))) {
      const alike = x.text === y.text && x.length === y.length;
      const written = (r: ImportRow) => `“${[alike ? (r.read ?? r.text) : r.text, r.length].filter(Boolean).join(" ")}”`;
      row = doubt({ ...row, matches: [...x.matches, ...y.matches.filter((m) => !x.matches.some((k) => k.item.id === m.item.id))].slice(0, 6) }, `Read as ${written(x)} and, the second time, as ${written(y)}: check it.`);
    }
    return [row];
  });
  return { rows, differs };
}
