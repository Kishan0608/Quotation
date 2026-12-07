"use client";

import { Archive, CheckCircle2, FileSpreadsheet, FolderUp, SkipForward, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { loadXlsx } from "@/lib/excel-load";
import { loadingCode, parseLoadingCode } from "@/lib/loading/code";
import { parseLoadingExcelFile, type ParsedLoadingFile } from "@/lib/loading/read-workbook";
import { existingLoadingKeys, importOldLoadings } from "./actions";

const BATCH = 8;

/** New rows green, duplicates red (never added), the rest amber (a number to type, a file not read). */
const ROW_TONE: Record<PreviewRow["status"], string> = {
  new: "bg-emerald-50 text-emerald-900",
  duplicate: "bg-red-50 text-red-800",
  needs_code: "bg-amber-50 text-amber-900",
  error: "bg-amber-50 text-amber-900",
};
const STATUS_LABEL: Record<PreviewRow["status"], string> = { new: "New", duplicate: "Duplicate", needs_code: "Needs no.", error: "Not read" };

/** How late a copy of a loading file is: "REVISED_2" (3) after "REVISED" (2) after the plain file (0). */
function revisionOf(fileName: string): number {
  const m = fileName.match(/\bREVISED?(?:[\s_-]*(\d+))?/i);
  return m ? 1 + Number(m[1] ?? 1) : 0;
}

type PreviewRow = {
  id: string;
  fileName: string;
  party: string;
  code: string;
  record: ParsedLoadingFile["record"] | null;
  status: "new" | "duplicate" | "needs_code" | "error";
  reason?: string;
};

/**
 * Loading data uploader: accepts the Client Loading Details folder, individual/multiple .xlsx files,
 * or old-loadings-import.json. Deduplicates against saved loadings (series + loading_no and source_file)
 * so re-uploading never creates duplicates.
 */
export function ImportOldLoadings() {
  const router = useRouter();
  const folderRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const jsonRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [parsing, setParsing] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [takenKeys, setTakenKeys] = useState<Set<string>>(() => new Set());
  const [takenFiles, setTakenFiles] = useState<Set<string>>(() => new Set());

  const resetInputs = () => {
    if (folderRef.current) folderRef.current.value = "";
    if (filesRef.current) filesRef.current.value = "";
    if (jsonRef.current) jsonRef.current.value = "";
  };

  const fetchExisting = async () => {
    const res = await existingLoadingKeys();
    if (!res.ok) {
      toast.error(res.error);
      return null;
    }
    const keys = new Set(res.data.keys);
    const files = new Set(res.data.sourceFiles);
    setTakenKeys(keys);
    setTakenFiles(files);
    return { keys, files, parties: res.data.parties };
  };

  const handleExcelFiles = async (fileList: FileList | File[]) => {
    const picked = [...fileList].filter((f) => !f.name.startsWith("~$"));
    if (!picked.length) return;
    setParsing(`Checking existing loadings…`);
    const existing = await fetchExisting();
    if (!existing) {
      setParsing(null);
      resetInputs();
      return;
    }

    const [{ default: ExcelJS }] = await Promise.all([import("exceljs")]);
    const seenFiles = new Set(existing.files);
    const out: PreviewRow[] = [];
    /** New loadings by number, to keep one file per number once all are read. */
    const pending = new Map<string, { row: PreviewRow; revision: number; modified: number }[]>();

    for (let i = 0; i < picked.length; i++) {
      const f = picked[i];
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      setParsing(`Reading ${i + 1} / ${picked.length}: ${f.name}`);

      if (!/\.(xlsx|xlsm|xls)$/i.test(f.name)) continue;

      const fileKey = rel.trim().toLowerCase();
      const nameKey = f.name.trim().toLowerCase();
      if (seenFiles.has(fileKey) || seenFiles.has(nameKey)) {
        const saved = existing.files.has(fileKey) || existing.files.has(nameKey);
        out.push({ id: `${i}:${rel}`, fileName: rel, party: "", code: "", record: null, status: "duplicate", reason: saved ? "This file is already uploaded" : "Same file twice in this upload" });
        continue;
      }

      try {
        const wb = await loadXlsx(ExcelJS, await f.arrayBuffer());
        const parsed = parseLoadingExcelFile(wb, { fileName: f.name, relativePath: rel, parties: existing.parties });
        if (!parsed) {
          out.push({ id: `${i}:${rel}`, fileName: rel, party: "", code: "", record: null, status: "error", reason: "No loading table or invoice sheets found" });
          continue;
        }
        const code = loadingCode(parsed.record);
        const key = `${parsed.record.series.toUpperCase()}:${parsed.record.loading_no}`;
        let status: PreviewRow["status"] = "new";
        let reason: string | undefined;
        if (parsed.needsCode) {
          status = "needs_code";
          reason = "Enter loading no. (e.g. FPP301)";
        } else if (existing.keys.has(key)) {
          status = "duplicate";
          reason = `${code} is already saved`;
        } else {
          seenFiles.add(fileKey);
        }
        const row: PreviewRow = {
          id: `${i}:${rel}`,
          fileName: rel,
          party: parsed.record.party,
          code: parsed.needsCode ? "" : code,
          record: parsed.record,
          status,
          reason,
        };
        out.push(row);
        if (status === "new") pending.set(key, [...(pending.get(key) ?? []), { row, revision: revisionOf(f.name), modified: f.lastModified }]);
      } catch {
        out.push({
          id: `${i}:${rel}`,
          fileName: rel,
          party: "",
          code: "",
          record: null,
          status: "error",
          reason: "Could not read Excel workbook",
        });
      }
    }

    // Two files with one number ("112 B18" and "112 B18 REVISED"): the latest revision goes in
    // (REVISED_2, then REVISED, then the newest file); the others are red, never added.
    for (const group of pending.values()) {
      if (group.length < 2) continue;
      const [keep, ...rest] = [...group].sort((a, b) => b.revision - a.revision || b.modified - a.modified);
      const keptName = keep.row.fileName.split("/").pop();
      for (const { row } of rest) {
        row.status = "duplicate";
        const sameParty = row.party.trim().toLowerCase() === keep.row.party.trim().toLowerCase();
        row.reason = sameParty ? `Older copy of ${row.code}: ${keptName} is used` : `${row.code} twice in this upload: ${keptName} is used`;
      }
    }

    setRows(out);
    setParsing(null);
    resetInputs();
  };

  const handleJsonFile = async (file: File) => {
    setParsing(`Reading ${file.name}…`);
    const existing = await fetchExisting();
    if (!existing) {
      setParsing(null);
      resetInputs();
      return;
    }
    try {
      const json = JSON.parse(await file.text()) as { kind?: string; loadings?: ParsedLoadingFile["record"][] };
      if (json.kind !== "quotation-panel/old-loadings" || !Array.isArray(json.loadings)) throw new Error();
      const seenKeys = new Set(existing.keys);
      const seenFiles = new Set(existing.files);
      const out: PreviewRow[] = json.loadings.map((r, i) => {
        const series = (r.series || "FPP").toUpperCase();
        const key = `${series}:${r.loading_no}`;
        const sf = (r.source_file || "").trim().toLowerCase();
        const dup = seenKeys.has(key) || (sf !== "" && seenFiles.has(sf));
        const saved = existing.keys.has(key) || (sf !== "" && existing.files.has(sf));
        if (!dup) {
          seenKeys.add(key);
          if (sf) seenFiles.add(sf);
        }
        return {
          id: `json:${i}`,
          fileName: r.source_file || `${series}${r.loading_no}`,
          party: r.party || "",
          code: `${series}${r.loading_no}`,
          record: { ...r, series },
          status: dup ? "duplicate" : "new",
          reason: dup ? (saved ? `${series}${r.loading_no} is already saved` : `${series}${r.loading_no} twice in this upload`) : undefined,
        };
      });
      setRows(out);
    } catch {
      toast.error("This is not a valid old-loadings JSON file (old-loadings-import.json).");
    } finally {
      setParsing(null);
      resetInputs();
    }
  };

  const updateRowCode = (id: string, text: string) => {
    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== id || !row.record) return row;
        const parsed = parseLoadingCode(text, row.record.series);
        if (!parsed) return { ...row, code: text.toUpperCase(), status: "needs_code", reason: "Enter e.g. FPP301" };
        const key = `${parsed.series}:${parsed.loading_no}`;
        const code = `${parsed.series}${parsed.loading_no}`;
        const saved = takenKeys.has(key) || takenFiles.has(row.record.source_file.trim().toLowerCase());
        // Another new row of this upload with the same number: only one of them can go in.
        const twice = prev.some((other) => other.id !== id && other.status === "new" && other.code === code);
        return {
          ...row,
          code,
          record: { ...row.record, series: parsed.series, loading_no: parsed.loading_no },
          status: saved || twice ? "duplicate" : "new",
          reason: saved ? `${code} is already saved` : twice ? `${code} twice in this upload` : undefined,
        };
      }),
    );
  };

  const updateRowParty = (id: string, party: string) => {
    setRows((prev) =>
      prev.map((row) => (row.id === id && row.record ? { ...row, party, record: { ...row.record, party: party.slice(0, 120) } } : row)),
    );
  };

  const ready = rows.filter((r) => r.status === "new" && r.record != null);
  const duplicates = rows.filter((r) => r.status === "duplicate").length;
  const errors = rows.filter((r) => r.status === "error" || r.status === "needs_code").length;

  const importReady = async () => {
    if (!ready.length) return;
    let inserted = 0;
    let skipped = duplicates;
    try {
      for (let i = 0; i < ready.length; i += BATCH) {
        setSaving(`${Math.min(i + BATCH, ready.length)} / ${ready.length}`);
        const batch = ready.slice(i, i + BATCH).map((r) => r.record!);
        const res = await importOldLoadings(batch);
        if (!res.ok) {
          toast.error(`${res.error} (${inserted} imported before this).`);
          return;
        }
        inserted += res.data.inserted;
        skipped += res.data.skipped;
      }
      toast.success(`${inserted} loading${inserted === 1 ? "" : "s"} imported${skipped ? `, ${skipped} duplicate${skipped === 1 ? "" : "s"} skipped` : ""}.`);
      setRows([]);
      setOpen(false);
      router.refresh();
    } finally {
      setSaving(null);
    }
  };

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} data-shortcut="u" aria-keyshortcuts="U" title="Upload previous loading files or the whole Client Loading Details folder (U)">
        <Archive /> Upload previous loadings
      </Button>

      <Modal
        open={open}
        onClose={() => {
          if (!parsing && !saving) setOpen(false);
        }}
        title="Upload previous loadings"
        description="Pick loading Excel files (.xls / .xlsx) or the whole Client Loading Details folder. New loadings show in green and are added; duplicates show in red and are never added."
        size="xl"
        locked={Boolean(parsing || saving)}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={Boolean(parsing || saving)}>
              Close
            </Button>
            {ready.length ? (
              <Button onClick={importReady} loading={saving != null}>
                <Upload /> {saving ? `Importing ${saving}` : `Import ${ready.length} new loading${ready.length === 1 ? "" : "s"}`}
              </Button>
            ) : null}
          </>
        }
      >
        <input
          ref={folderRef}
          type="file"
          multiple
          // @ts-expect-error webkitdirectory is standard in Chromium/Edge/Firefox for folder uploads
          webkitdirectory=""
          className="hidden"
          onChange={(e) => e.target.files?.length && void handleExcelFiles(e.target.files)}
        />
        <input
          ref={filesRef}
          type="file"
          multiple
          accept=".xlsx,.xlsm,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel"
          className="hidden"
          onChange={(e) => e.target.files?.length && void handleExcelFiles(e.target.files)}
        />
        <input ref={jsonRef} type="file" accept=".json,application/json" className="hidden" onChange={(e) => e.target.files?.[0] && void handleJsonFile(e.target.files[0])} />

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (parsing || saving) return;
            const files = e.dataTransfer.files;
            if (!files.length) return;
            if (files.length === 1 && /\.json$/i.test(files[0].name)) void handleJsonFile(files[0]);
            else void handleExcelFiles(files);
          }}
          className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4"
        >
          <Button variant="primary" onClick={() => filesRef.current?.click()} disabled={parsing != null}>
            <FileSpreadsheet /> Select Excel file(s)
          </Button>
          <Button variant="outline" onClick={() => folderRef.current?.click()} loading={parsing != null}>
            <FolderUp /> Select Client Loading Folder
          </Button>
          <Button variant="ghost" onClick={() => jsonRef.current?.click()} disabled={parsing != null}>
            <Archive /> Import JSON
          </Button>
          {parsing ? <span className="ml-auto text-xs font-medium text-slate-600">{parsing}</span> : <span className="ml-auto text-[11px] text-slate-500">Or drag &amp; drop .xlsx / .xlsm files here</span>}
        </div>

        {rows.length > 0 ? (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge tone="green">
                <CheckCircle2 className="size-3.5" /> {ready.length} new (will be added)
              </Badge>
              <Badge tone="red">
                <SkipForward className="size-3.5" /> {duplicates} duplicate{duplicates === 1 ? "" : "s"} (not added)
              </Badge>
              {errors ? <Badge tone="amber">{errors} need{errors === 1 ? "s" : ""} attention</Badge> : null}
            </div>

            <div className="scroll-thin max-h-[50vh] overflow-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-slate-600">
                  <tr className="border-b border-slate-200">
                    <th className="w-24 px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">File</th>
                    <th className="px-3 py-2 font-medium">Code</th>
                    <th className="px-3 py-2 font-medium">Party</th>
                    <th className="px-3 py-2 text-right font-medium">Items</th>
                    <th className="px-3 py-2 text-right font-medium">Cont.</th>
                    <th className="px-3 py-2 font-medium">Why</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white">
                  {rows.map((r) => (
                    <tr key={r.id} className={ROW_TONE[r.status]}>
                      <td className="px-3 py-2">
                        <Badge tone={r.status === "new" ? "green" : r.status === "duplicate" ? "red" : "amber"} className="font-semibold">
                          {STATUS_LABEL[r.status]}
                        </Badge>
                      </td>
                      <td className="max-w-[220px] truncate px-3 py-2 font-medium" title={r.fileName}>
                        {r.fileName}
                      </td>
                      <td className="w-28 px-3 py-1.5">
                        {/* A red row can get its own number ("208 MUKESHJI" is another loading than "208 KA"): free = green. */}
                        {r.record ? (
                          <Input value={r.code} onChange={(e) => updateRowCode(r.id, e.target.value)} placeholder="FPP301" className="h-7 bg-white px-2 text-xs uppercase" title="Loading no.: type another number to add this file as its own loading" />
                        ) : (
                          <span>{r.code || "—"}</span>
                        )}
                      </td>
                      <td className="w-40 px-3 py-1.5">
                        {r.record && (r.status === "new" || r.status === "needs_code") ? (
                          <Input value={r.party} onChange={(e) => updateRowParty(r.id, e.target.value)} placeholder="Party" className="h-7 px-2 text-xs" />
                        ) : (
                          <span>{r.party || "—"}</span>
                        )}
                      </td>
                      <td className="num px-3 py-2 text-right">{r.record?.items.length ?? 0}</td>
                      <td className="num px-3 py-2 text-right">{r.record?.containers.length ?? 0}</td>
                      <td className="px-3 py-2">{r.status === "new" ? (r.record?.sheets ? "With all its sheets" : "Will be added") : r.reason || "Skipped"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
