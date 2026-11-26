import type { Workbook } from "exceljs";

/**
 * An .xlsx made readable for ExcelJS, for the import (which needs the cells, not the pictures).
 * Some tools write files ExcelJS fails on ("Cannot read properties of undefined (reading
 * 'anchors')", seen in 11112.xlsx): pictures without the usual "xdr:" prefix, which it reads as
 * nothing, and absolute links between the parts ("/xl/drawings/drawing1.xml"). So the pictures
 * are dropped and the links made relative, the way Excel writes them.
 */
export async function repairXlsx(data: ArrayBuffer): Promise<ArrayBuffer> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/drawings\//.test(name)) zip.remove(name);
    else if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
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
 * Reads an .xlsx with ExcelJS; a file it can't open as it is gets its links repaired and is read
 * again into a fresh workbook (the failed read may have left half a workbook behind).
 */
export async function loadXlsx(ExcelJS: { Workbook: new () => Workbook }, data: ArrayBuffer): Promise<Workbook> {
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
