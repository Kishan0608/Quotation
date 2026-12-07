/**
 * Reads every .xlsx loading workbook inside "Client Loading Details/" (recursively, customer-wise)
 * and writes "old-loadings-import.json" (ready for Upload loadings -> Import JSON), or checks duplicates.
 *
 * Usage: npx tsx scripts/import-loadings.ts
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import { loadXlsx } from "../src/lib/excel-load";
import { parseLoadingExcelFile, type ParsedLoadingFile } from "../src/lib/loading/read-workbook";

const root = path.resolve(__dirname, "..");
const folder = path.join(root, "Client Loading Details");

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) files.push(...(await walk(full)));
    else if (e.isFile() && /\.(xlsx|xlsm|xls)$/i.test(e.name) && !e.name.startsWith("~$")) files.push(full);
  }
  return files;
}

async function main() {
  const files = await walk(folder);
  const seen = new Set<string>();
  const loadings: ParsedLoadingFile["record"][] = [];

  for (const full of files) {
    const rel = path.relative(folder, full).replace(/\\/g, "/");
    try {
      const buf = await readFile(full);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      const wb = await loadXlsx(ExcelJS, ab);
      const parsed = parseLoadingExcelFile(wb, { fileName: path.basename(full), relativePath: rel });
      if (!parsed || parsed.needsCode) {
        console.warn(`Skipped (missing loading no. or table): ${rel}`);
        continue;
      }
      const key = `${parsed.record.series.toUpperCase()}:${parsed.record.loading_no}`;
      if (seen.has(key)) {
        console.warn(`Duplicate skipped (${key}): ${rel}`);
        continue;
      }
      seen.add(key);
      loadings.push(parsed.record);
    } catch (err) {
      console.warn(`Failed to read ${rel}:`, err instanceof Error ? err.message : err);
    }
  }

  const outPath = path.join(root, "old-loadings-import.json");
  await writeFile(outPath, JSON.stringify({ kind: "quotation-panel/old-loadings", loadings }, null, 2), "utf8");
  console.log(`Parsed ${loadings.length} unique loadings -> ${path.relative(root, outPath)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
