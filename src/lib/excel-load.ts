import type { Workbook } from "exceljs";

const isLegacyOle = (data: ArrayBuffer) => {
  const b = new Uint8Array(data, 0, Math.min(4, data.byteLength));
  return b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
};

/**
 * An .xlsx / .xlsm made readable for ExcelJS, for the import (which needs the cells, not the pictures/macros).
 * Some tools write files ExcelJS fails on ("Cannot read properties of undefined (reading
 * 'anchors')", seen in 11112.xlsx): pictures without the usual "xdr:" prefix, which it reads as
 * nothing, and absolute links between the parts ("/xl/drawings/drawing1.xml"). So the pictures
 * and VBA macros are dropped and the links made relative, the way Excel writes them.
 */
export async function repairXlsx(data: ArrayBuffer): Promise<ArrayBuffer> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  // Parts written with a prefix on Excel's own names ("<x:workbook xmlns:x=...>", "<x:c>", as some
  // tools save price lists; PIPE_FITTINGS_PRICE_LIST.xlsx, 2026-12-19): ExcelJS finds no sheets in
  // them. The prefix is taken off, as Excel itself writes these parts.
  const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/.*\.xml$/.test(n))) {
    const xml = await zip.file(name)!.async("string");
    const m = xml.match(new RegExp(`xmlns:(\\w+)="${MAIN.replace(/[.\/]/g, "\\$&")}"`));
    if (!m) continue;
    const p = m[1];
    const fixed = xml
      .replace(new RegExp(`<(/?)${p}:`, "g"), "<$1")
      .replace(new RegExp(`xmlns:${p}="`), 'xmlns="');
    zip.file(name, fixed);
  }
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/drawings\//.test(name) || /^xl\/vbaProject\.bin$/i.test(name)) zip.remove(name);
    else if (name === "[Content_Types].xml") {
      const xml = await zip.file(name)!.async("string");
      const fixed = xml.replace(/application\/vnd\.ms-excel\.sheet\.macroEnabled\.main\+xml/g, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml");
      if (fixed !== xml) zip.file(name, fixed);
    } else if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
      const xml = await zip.file(name)!.async("string");
      const fixed = xml.replace(/<(\w+:)?drawing\b[^>]*\/>/g, "");
      if (fixed !== xml) zip.file(name, fixed);
    }
  }
  for (const name of Object.keys(zip.files).filter((n) => n.endsWith(".rels"))) {
    // "xl/worksheets/_rels/sheet1.xml.rels" belongs to a part in "xl/worksheets/".
    const from = name.replace(/_rels\/[^/]*$/, "").split("/").filter(Boolean);
    const xml = await zip.file(name)!.async("string");
    const fixed = xml.replace(/<Relationship\b[^>]*\/relationships\/drawing"[^>]*\/>/g, "").replace(/Target="\/([^"]+)"/g, (_, target: string) => {
      const to = target.split("/");
      let same = 0;
      while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
      return `Target="${[...Array(from.length - same).fill(".."), ...to.slice(same)].join("/")}"`;
    });
    if (fixed !== xml) zip.file(name, fixed);
  }
  return zip.generateAsync({ type: "arraybuffer" });
}

/**
 * Reads an .xlsx / .xlsm / .xls workbook into ExcelJS. Legacy binary Excel 97-2003 (.xls, OLE2)
 * workbooks are read natively via `readLegacyXls`; .xlsx / .xlsm files whose drawings/macros trip
 * ExcelJS get repaired and retried.
 */
export async function loadXlsx(ExcelJS: { Workbook: new () => Workbook }, data: ArrayBuffer): Promise<Workbook> {
  if (isLegacyOle(data)) {
    const { readLegacyXls } = await import("./xls-read");
    return readLegacyXls(ExcelJS, data);
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(data);
    return wb;
  } catch (first) {
    let repaired: ArrayBuffer;
    try {
      repaired = await repairXlsx(data);
    } catch {
      throw first;
    }
    const retry = new ExcelJS.Workbook();
    await retry.xlsx.load(repaired);
    return retry;
  }
}
