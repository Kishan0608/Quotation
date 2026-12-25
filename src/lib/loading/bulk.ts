import type { LoadingSheet } from "./china-file";
import { DEFAULT_SERIES } from "./code";
import { codeFromFileName } from "./read-workbook";
import { mergeLoadingSheets, newestVersions, type MergedSheet } from "./merge-sheets";
import type { Workbook } from "./workbook";

/** One file of a bulk upload, read. */
export type BulkFile = { name: string; sheet: LoadingSheet; invoiceSheets: Workbook | null; scanned: boolean; modified?: number };
/** One loading to add: the files with its number, put together (loading_no null: no number found, it is typed). */
export type BulkGroup = { series: string; loading_no: number | null; names: string[]; /** Earlier versions, not used (FPP295 when FPP295 REVISED is here). */ older: string[]; sheet: MergedSheet; invoiceSheets: Workbook | null; scanned: boolean };

/**
 * The files of a bulk upload as loadings: the number in the file's title, else in its name. Files with
 * the same number are one loading (a file per container; of a file and its REVISED one only the
 * newest); the lowest number first, the ones without
 * a number last.
 */
export function groupBulkFiles(files: BulkFile[]): BulkGroup[] {
  const groups = new Map<string, { series: string; loading_no: number | null; files: BulkFile[] }>();
  files.forEach((f, i) => {
    const named = f.sheet.loadingNo ? null : codeFromFileName(f.name);
    const loading_no = f.sheet.loadingNo || named?.loading_no || null;
    const series = (f.sheet.loadingNo ? f.sheet.series : named?.series) || DEFAULT_SERIES;
    const key = loading_no ? `${series}:${loading_no}` : `file ${i}`;
    const g = groups.get(key) ?? { series, loading_no, files: [] };
    g.files.push(f);
    groups.set(key, g);
  });
  return [...groups.values()]
    .map((g) => {
      const { kept, older } = newestVersions(g.files);
      return { ...g, files: kept.map((i) => g.files[i]), older: older.map((o) => g.files[o.index].name) };
    })
    .map((g) => ({
      series: g.series,
      loading_no: g.loading_no,
      names: g.files.map((f) => f.name),
      older: g.older,
      sheet: mergeLoadingSheets(g.files.map((f) => f.sheet)).sheet,
      invoiceSheets: g.files.find((f) => f.invoiceSheets?.sheets.some((s) => s.name === "ACT INV"))?.invoiceSheets ?? null,
      scanned: g.files.some((f) => f.scanned),
    }))
    .sort((a, b) => (a.loading_no == null ? 1 : 0) - (b.loading_no == null ? 1 : 0) || a.series.localeCompare(b.series) || (a.loading_no ?? 0) - (b.loading_no ?? 0));
}
