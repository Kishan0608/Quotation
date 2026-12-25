import { INVOICE_SHEETS, withConsigneeLook } from "./invoice-sheets";
import type { WbCell, WbSheet, Workbook } from "./workbook";

/**
 * The consignee on the invoice sheets (Consignee: in A7, its name in A8, its address in A9 and A10).
 * The address comes from the customer list, else from the client's details on Sheet1 (the user,
 * 2026-12-25: "if the customer is in the list its data comes, if not it comes from Sheet1").
 */
const ACT = "ACT INV";
const linesOf = (t: string | null | undefined) => (t ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
/** The same company however it is written: "D.P.GLOBAL TRADE" = "D P Global Trade"; "PVT LTD" = "PRIVATE LIMITED". */
const nameKey = (t: string) =>
  t
    .toUpperCase()
    .replace(/\bPRIVATE\b/g, "PVT")
    .replace(/\bLIMITED\b/g, "LTD")
    .replace(/[^A-Z0-9]/g, "");
export const sameCompany = (a: string, b: string) => nameKey(a) !== "" && nameKey(a) === nameKey(b);

/** Lines of the client's details that are not its address: tax and phone numbers, mails, the state's code ... */
const NOT_ADDRESS = /^(?:GST|VAT|IEC|PAN|CIN|TAX|TEL|PHONE|PH\b|MOB|FAX|E-?\s*MAIL|CONTACT|ATTN|KIND\s+ATTN|WEB|B\/?L\b|SHIPPING|HUAXUN|CONTAINER)/i;
const LABEL = /^(?:ADDRESS|ADDR|ADD|CITY|STATE|COUNTRY|POSTAL\s*CODE|PIN\s*CODE|PINCODE|PIN|ZIP(?:\s*CODE)?)\s*(?:[:：]\s*-?|-|\.)\s*/i;

/** The client's name on Sheet1; "" when the file has its own title or date line there instead. */
export const clientInDetails = (details: string) => {
  const name = linesOf(details)[0] ?? "";
  return /SHIPMENT|箱号|发货|^\s*FPP\s?\d/i.test(name) ? "" : name;
};

/** The address in the client's details ("MONTEX FORGE INDUSTRIES / PLOT NO ... / City:Taloja / Country: India / PAN ..."): its lines after the name. */
export function addressInDetails(details: string): string[] {
  const out: string[] = [];
  for (const line of linesOf(details).slice(1)) {
    if (NOT_ADDRESS.test(line) || /\S+@\S+\.\S+/.test(line)) continue;
    const text = line
      .replace(LABEL, "")
      // A phone at the end of an address line, and labels inside it ("Surat, CITY - Surat, STATE - Gujarat").
      .replace(/[\s,;]*\b(?:MO|MOB|MOBILE|TEL|PH|PHONE)\s*(?:NO)?\s*[.:：][\s\S]*$/i, "")
      .replace(/\b(?:CITY|STATE|COUNTRY|PIN\s?CODE)\s*[-:：]\s*/gi, "")
      .split(/,\s*/)
      .filter((part, i, all) => part.trim() && part.trim().toUpperCase() !== all[i - 1]?.trim().toUpperCase())
      .join(", ")
      .replace(/[\s,;]+$/, "")
      .trim();
    // "City:Taloja" says nothing new when the lines above have it.
    if (!text || out.some((o) => o.toUpperCase().split(/[^A-Z0-9]+/).join(" ").includes(text.toUpperCase().split(/[^A-Z0-9]+/).join(" ")))) continue;
    out.push(text);
  }
  return out;
}

/** How wide the text is, in capitals: small letters and digits are narrower, spaces and commas thin. */
const widthOf = (text: string) => [...text].reduce((n, c) => n + (/[ .,:;'()/|-]|[ijlt]/.test(c) ? 0.4 : /[a-z0-9]/.test(c) ? 0.72 : /[MW]/.test(c) ? 1.3 : 1), 0);
/** What fits on an address line before the details on its right (Date:, B/L No: ...). */
const LINE_ROOM = 52;

/** The address on the two lines the sheets have for it: as it is when both fit, else shared out over the two. */
export function addressRows(address: string[]): [string, string] {
  const [first = "", ...rest] = address.map((l) => l.trim()).filter(Boolean);
  const second = rest.join(", ").replace(/,\s*,/g, ",");
  if (Math.max(widthOf(first), widthOf(second)) <= LINE_ROOM) return [first, second];
  const all = [first.replace(/[,\s]+$/, ""), second].filter(Boolean).join(", ");
  // Cut where the longer line is shortest: at a comma when both lines then fit, else at any space.
  const longer = (cut: number) => Math.max(widthOf(all.slice(0, cut).trim()), widthOf(all.slice(cut).trim()));
  const cutAt = (re: RegExp) => [...all.matchAll(re)].map((m) => m.index + m[0].length).sort((x, y) => longer(x) - longer(y))[0];
  const comma = cutAt(/,\s*/g);
  const cut = comma != null && longer(comma) <= LINE_ROOM ? comma : (cutAt(/[,\s]\s*/g) ?? all.length);
  // Too long even so: the post office's own line goes (the postal code stays).
  const shorter = address.filter((l) => !/\bpost office\b/i.test(l));
  if (longer(cut) > LINE_ROOM && shorter.length < address.length && shorter.length) return addressRows(shorter);
  return [all.slice(0, cut).trim(), all.slice(cut).trim()];
}

const shown = (s: WbSheet | undefined, a: string) => String(s?.cells[a]?.v ?? "").trim();
const empty = (s: WbSheet, a: string) => !s.cells[a]?.f && shown(s, a) === "";

/** The consignee as ACT INV has it: the name and the address lines. */
export const consigneeOnSheets = (wb: Workbook, fallback = "") => {
  const act = wb.sheets.find((s) => s.name === ACT);
  return ["A8", "A9", "A10"].map((a) => shown(act, a)).filter(Boolean).join("\n") || fallback;
};

function put(wb: Workbook, name: string, cells: Record<string, WbCell>): Workbook {
  return {
    ...wb,
    sheets: wb.sheets.map((s) => (s.name === name ? { ...s, cells: { ...s.cells, ...Object.fromEntries(Object.entries(cells).map(([a, c]) => [a, { ...c, s: s.cells[a]?.s }])) } } : s)),
  };
}

/** The consignee (its name, then its address lines) on ACT INV and the Performa; the other sheets follow ACT INV. */
export function applyConsigneeToSheets(wb: Workbook, text: string, onlyWhenEmpty = false): Workbook {
  const [name = "", ...address] = linesOf(text);
  const [a9, a10] = addressRows(address);
  let out = wb;
  for (const sheet of [ACT, "Performa"]) {
    const sh = out.sheets.find((s) => s.name === sheet);
    if (!sh || sh.cells.A8?.f) continue;
    if (onlyWhenEmpty && shown(sh, "A8")) continue;
    out = put(out, sheet, { A8: { v: name }, A9: { v: a9 }, A10: { v: a10 } });
  }
  // The name dark, the address light and small, on the first 4 sheets.
  return withConsigneeLook(out);
}

/**
 * The consignee's address filled where only its name stands: the customer list's (`customer`), else
 * the client's details on Sheet1 when they are this company's (another company's address never goes
 * under it: S.K & SONS on a loading imported by SKF IRON AND MINING). An address already there stays.
 */
export function withConsigneeAddress(wb: Workbook, from: { clientInfo: string; customer?: { name: string; address: string | null } | null }): Workbook {
  const act = wb.sheets.find((s) => s.name === ACT);
  if (!act || !/^\s*Consignee/i.test(shown(act, "A7"))) return wb;
  const name = shown(act, "A8");
  if (!name || !empty(act, "A9") || !empty(act, "A10")) return wb;
  const saved = from.customer && sameCompany(from.customer.name, name) ? linesOf(from.customer.address) : [];
  const address = saved.length ? saved : sameCompany(linesOf(from.clientInfo)[0] ?? "", name) ? addressInDetails(from.clientInfo) : [];
  if (!address.length) return wb;
  const [a9, a10] = addressRows(address);
  let out = put(wb, ACT, { A9: { v: a9 }, A10: { v: a10 } });
  for (const sheet of INVOICE_SHEETS) {
    if (sheet === ACT || sheet === "C.O") continue;
    const sh = out.sheets.find((s) => s.name === sheet);
    if (!sh || !/^\s*Consignee/i.test(shown(sh, "A7")) || !empty(sh, "A9") || !empty(sh, "A10")) continue;
    // The name typed on this sheet is another one: its address is not this.
    if (!sh.cells.A8?.f && !sameCompany(shown(sh, "A8"), name)) continue;
    out = put(out, sheet, { A9: { f: `='${ACT}'!A9` }, A10: { f: `='${ACT}'!A10` } });
  }
  return withConsigneeLook(out);
}
