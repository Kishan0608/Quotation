import type { Box } from "./layout";
import type { PageMarks, Rule } from "./pdf-cells";

type Matrix = [number, number, number, number, number, number];
type PdfPage = Awaited<ReturnType<Awaited<ReturnType<typeof import("unpdf").getDocumentProxy>>["getPage"]>>;
type Ops = Record<string, number>;

const mul = (m: Matrix, n: number[]): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const at = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** A filled shape this thin is a line (Excel, Chrome and Word draw borders as thin filled boxes). */
const THIN = 2.6;
/** pdf.js writes a path as numbers: a code (0 move, 1 line, 2 curve, 3 quadratic, 4 close) and its points. */
const POINTS = [1, 1, 3, 2, 0];

/**
 * What a PDF page has on it: every text with its place, and the lines drawn on it, as the page is
 * read (a page turned with /Rotate, or printed sideways, is turned upright).
 * `trust`: "text" = the page's own text, exact; "picture" = a scan (its text, if any, is a
 * scanner's guess laid over the picture), or a font whose letters can't be told: to be read from
 * the page's picture instead.
 */
export async function pageMarks(page: PdfPage, OPS: Ops): Promise<PageMarks & { trust: "text" | "picture" }> {
  const view = page.getViewport({ scale: 1 });
  const base = view.transform as Matrix;
  const [content, list] = await Promise.all([page.getTextContent(), page.getOperatorList()]);

  type Placed = Box & { turn: number };
  const texts: Placed[] = [];
  for (const item of content.items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const t = mul(base, item.transform as number[]);
    const h = Math.hypot(t[2], t[3]) || Math.abs(item.height) || 8;
    // The way the text runs, in quarter turns (a slanted "DRAFT" stamp is left out).
    const angle = Math.atan2(t[1], t[0]) / (Math.PI / 2);
    const turn = Math.round(angle);
    if (Math.abs(angle - turn) > 0.06) continue;
    const w = item.width;
    const lead = item.str.length - item.str.trimStart().length;
    const skip = lead ? (w * lead * 0.5) / item.str.length : 0;
    const quarter = ((turn % 4) + 4) % 4;
    const [x, y] = [t[4], t[5]];
    const box =
      quarter === 0 ? { x0: x + skip, x1: x + w, y0: y - h, y1: y } : quarter === 1 ? { x0: x, x1: x + h, y0: y + skip, y1: y + w } : quarter === 2 ? { x0: x - w, x1: x, y0: y, y1: y + h } : { x0: x - h, x1: x, y0: y - w, y1: y };
    texts.push({ ...box, text: item.str.trim(), conf: 100, turn: quarter });
  }

  const v: Rule[] = [];
  const h: Rule[] = [];
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    if (Math.abs(x1 - x0) <= 0.8 && Math.abs(y1 - y0) > 0.8) v.push({ at: (x0 + x1) / 2, from: Math.min(y0, y1), to: Math.max(y0, y1) });
    else if (Math.abs(y1 - y0) <= 0.8 && Math.abs(x1 - x0) > 0.8) h.push({ at: (y0 + y1) / 2, from: Math.min(x0, x1), to: Math.max(x0, x1) });
  };
  let ctm: Matrix = base;
  const saved: Matrix[] = [];
  let mode = 0;
  const modes: number[] = [];
  let hidden = 0;
  let shown = 0;
  let picture = 0;
  const FILL = new Set([OPS.fill, OPS.eoFill]);
  const STROKE = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const TEXT = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  const PICTURE = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    const args = list.argsArray[i] as unknown[];
    if (fn === OPS.save) {
      saved.push(ctm);
      modes.push(mode);
    } else if (fn === OPS.restore) {
      ctm = saved.pop() ?? base;
      mode = modes.pop() ?? 0;
    } else if (fn === OPS.transform) ctm = mul(ctm, args as number[]);
    else if (fn === OPS.paintFormXObjectBegin) {
      saved.push(ctm);
      modes.push(mode);
      const m = args[0] as ArrayLike<number> | null;
      if (m && m.length === 6) ctm = mul(ctm, Array.from(m));
    } else if (fn === OPS.paintFormXObjectEnd) {
      ctm = saved.pop() ?? base;
      mode = modes.pop() ?? 0;
    } else if (fn === OPS.setTextRenderingMode) mode = Number(args[0]);
    else if (TEXT.has(fn)) {
      const n = Array.isArray(args[0]) ? args[0].length : 1;
      if (mode === 3 || mode === 7) hidden += n;
      else shown += n;
    } else if (PICTURE.has(fn)) picture += Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]);
    else if (fn === OPS.constructPath) {
      const paint = Number(args[0]);
      const stroked = STROKE.has(paint);
      if (!stroked && !FILL.has(paint)) continue;
      const data = (args[1] as (ArrayLike<number> | null)[] | null)?.[0];
      if (!data) continue;
      let start: [number, number] = [0, 0];
      let here: [number, number] = [0, 0];
      let shape: [number, number][] = [];
      let curved = false;
      const flush = () => {
        if (!stroked && !curved && shape.length >= 2) {
          const xs = shape.map((p) => p[0]);
          const ys = shape.map((p) => p[1]);
          const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
          if (x1 - x0 <= THIN && y1 - y0 > THIN) v.push({ at: (x0 + x1) / 2, from: y0, to: y1 });
          else if (y1 - y0 <= THIN && x1 - x0 > THIN) h.push({ at: (y0 + y1) / 2, from: x0, to: x1 });
        }
        shape = [];
        curved = false;
      };
      for (let k = 0; k < data.length; ) {
        const code = data[k++];
        const n = POINTS[code] ?? 0;
        const to = n ? at(ctm, data[k + 2 * n - 2], data[k + 2 * n - 1]) : start;
        k += 2 * n;
        if (code === 0) {
          flush();
          start = to;
        } else if (code === 1 || code === 4) {
          if (stroked) line(here[0], here[1], to[0], to[1]);
        } else curved = true;
        here = to;
        shape.push(to);
      }
      flush();
    }
  }

  // Letters without a meaning (a font without its table of letters) can't be read as text.
  const letters = texts.map((t) => t.text).join("");
  const odd = (letters.match(/[\uE000-\uF8FF\uFFFD\u0000-\u0008\u000E-\u001F]/g) ?? []).length;
  const pictureShare = picture / Math.max(1, view.width * view.height);
  // An empty page is no picture; a page with only a picture on it, or a scanner's own text laid over one, is.
  const trust = (!letters && pictureShare > 0.08) || (letters && odd > 0.12 * letters.length) || (hidden > shown && pictureShare > 0.3) ? "picture" : "text";

  // Printed sideways (most of the text runs up or down the page): turned upright.
  const count = [0, 0, 0, 0];
  for (const t of texts) count[t.turn] += t.text.length;
  const turn = count.indexOf(Math.max(...count));
  const kept = texts.filter((t) => t.turn === turn);
  const { width: W, height: H } = view;
  if (turn === 0) return { boxes: kept.map(plain), v, h, width: W, height: H, trust };
  const spin = (x: number, y: number): [number, number] => (turn === 1 ? [y, W - x] : turn === 2 ? [W - x, H - y] : [H - y, x]);
  const boxes = kept.map((t) => {
    const [a, b] = [spin(t.x0, t.y0), spin(t.x1, t.y1)];
    return { text: t.text, conf: 100, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) };
  });
  const rule = (x0: number, y0: number, x1: number, y1: number): { up: boolean; r: Rule } => {
    const [a, b] = [spin(x0, y0), spin(x1, y1)];
    const up = Math.abs(a[0] - b[0]) < Math.abs(a[1] - b[1]);
    return { up, r: up ? { at: a[0], from: Math.min(a[1], b[1]), to: Math.max(a[1], b[1]) } : { at: a[1], from: Math.min(a[0], b[0]), to: Math.max(a[0], b[0]) } };
  };
  const all = [...v.map((r) => rule(r.at, r.from, r.at, r.to)), ...h.map((r) => rule(r.from, r.at, r.to, r.at))];
  return { boxes, v: all.filter((r) => r.up).map((r) => r.r), h: all.filter((r) => !r.up).map((r) => r.r), width: turn === 2 ? W : H, height: turn === 2 ? H : W, trust };
}

const plain = ({ text, x0, x1, y0, y1, conf }: Box): Box => ({ text, x0, x1, y0, y1, conf });
