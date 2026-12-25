"use client";

import { CheckCircle2, CircleAlert, Files, FileUp, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { fetchLiveRate } from "@/components/quotation/exchange-rate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { RingSpinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import { todayISO } from "@/lib/format";
import { groupBulkFiles, type BulkFile, type BulkGroup } from "@/lib/loading/bulk";
import { parseLoadingCode } from "@/lib/loading/code";
import { newLoading, titleMarkWords } from "@/lib/loading/defaults";
import { LOADING_FILE_ACCEPT, loadingFileKind } from "@/lib/loading/file-formats";
import { existingLoadingKeys, loadingStart, loadPartyDefaults, saveLoading } from "./actions";

type State = "ready" | "saved" | "number" | "adding" | "added" | "failed";
type Row = BulkGroup & { id: string; code: string; state: State; note?: string };

const BADGE: Record<State, { tone: "green" | "red" | "amber" | "brand"; text: string }> = {
  ready: { tone: "green", text: "Ready" },
  saved: { tone: "red", text: "Already saved" },
  number: { tone: "amber", text: "Needs no." },
  adding: { tone: "brand", text: "Adding" },
  added: { tone: "green", text: "Added" },
  failed: { tone: "red", text: "Not added" },
};
const keyOf = (l: { series: string; loading_no: number }) => `${l.series.toUpperCase()}:${l.loading_no}`;

/**
 * Upload bulk (the user, 2026-12-25): the China loading files of several loadings at once (FPP321 to
 * FPP330). Each is made as a new loading exactly as its file dropped in the editor makes it, lowest
 * number first, not verified; then the first one opens to be checked, and each Verify opens the next.
 */
export function BulkUpload() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [unread, setUnread] = useState<{ name: string; why: string }[]>([]);
  const [saved, setSaved] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const stateOf = (group: BulkGroup, all: BulkGroup[], keys: Set<string>): Pick<Row, "state" | "note"> => {
    if (group.loading_no == null) return { state: "number", note: "No loading no. in the file or its name: type it (FPP321)" };
    const key = keyOf({ series: group.series, loading_no: group.loading_no });
    if (keys.has(key)) return { state: "saved", note: "It is not added again" };
    if (all.some((g) => g !== group && g.loading_no != null && keyOf({ series: g.series, loading_no: g.loading_no }) === key)) return { state: "number", note: "Another file here has this number" };
    return { state: "ready" };
  };

  const read = async (dropped: File[]) => {
    const files = dropped.filter((f) => !f.name.startsWith("~$") && loadingFileKind(f.name, f.type) != null);
    if (!files.length) return void toast.error("Choose loading files: Excel, .ods, CSV, PDF or pictures.");
    setBusy("Checking the saved loadings…");
    try {
      const [existing, { readLoadingFiles }, { readInvoiceWorkbookSheets, readLoadingWorkbook }] = await Promise.all([existingLoadingKeys(), import("@/lib/loading/read-file"), import("@/lib/loading/read-workbook")]);
      if (!existing.ok) return void toast.error(existing.error);
      const keys = new Set(existing.data.keys);
      setSaved(keys);
      const got: BulkFile[] = [];
      const bad: { name: string; why: string }[] = [];
      for (const [i, file] of files.entries()) {
        setBusy(`Reading ${i + 1} of ${files.length}: ${file.name}`);
        try {
          const { reads, failed } = await readLoadingFiles([file], "loading");
          bad.push(...failed);
          for (const r of reads) {
            const sheet = readLoadingWorkbook(r.wb);
            if (sheet) got.push({ name: file.name, sheet, invoiceSheets: readInvoiceWorkbookSheets(r.wb), scanned: r.how !== "file", modified: file.lastModified });
            else bad.push({ name: file.name, why: "No item table found (ITEMS and QTY headings)" });
          }
        } catch (e) {
          bad.push({ name: file.name, why: e instanceof Error && e.name === "LoadingFileError" ? e.message : "It could not be read" });
        }
      }
      const groups = groupBulkFiles(got);
      setRows(groups.map((g, i) => ({ ...g, id: `${i}:${g.names.join("|")}`, code: g.loading_no == null ? "" : `${g.series}${g.loading_no}`, ...stateOf(g, groups, keys) })));
      setUnread(bad);
    } catch (e) {
      console.error(e);
      toast.error("The files could not be read.");
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  };

  const setCode = (id: string, text: string) =>
    setRows((prev) => {
      const next = prev.map((r) => {
        if (r.id !== id) return r;
        const p = parseLoadingCode(text, r.series);
        return { ...r, code: text.toUpperCase(), loading_no: p?.loading_no ?? null, series: p?.series ?? r.series };
      });
      return next.map((r) => (r.state === "added" ? r : { ...r, ...stateOf(r, next, saved) }));
    });

  /** One loading made from its file(s), as the editor makes it from the same file, and saved. */
  const add = async (row: Row, rate: number | null): Promise<string> => {
    const { sheet, invoiceSheets } = row;
    const [{ customerConsigneeText, priceLines, withLoadingFile }, { buildInvoiceSheets }, { clientInDetails, consigneeOnSheets }, { lengthsFor }] = await Promise.all([
      import("@/lib/loading/from-file"),
      import("@/lib/loading/invoice-sheets"),
      import("@/lib/loading/consignee"),
      import("@/lib/loading/defaults"),
    ]);
    const clientName = clientInDetails(sheet.clientInfo.join("\n")) || (invoiceSheets ? consigneeOnSheets(invoiceSheets).split("\n")[0] : "") || "";
    const start = await loadingStart({ title: sheet.title, customerName: clientName });
    if (!start.ok) throw new Error(start.error);
    const customer = start.data.customer;
    const mark = titleMarkWords(sheet.title)[0] ?? "";
    const party = start.data.guess || mark || customer?.name || customerConsigneeText({ name: clientName, address: null });
    const loadingNo = row.loading_no!;
    const known = party ? await loadPartyDefaults(party, undefined, loadingNo) : null;
    if (known && !known.ok) throw new Error(known.error);
    const last = known?.data.last ?? null;
    const blank = newLoading({ loadingNo, series: row.series, date: sheet.date ?? todayISO(), rate });
    const items = priceLines(
      lengthsFor(
        sheet.items.map(({ china, ...i }) => ({ ...i, china_price: china ? i.price : (i.china_price ?? null), price: china ? null : i.price, price_from: china ? undefined : ("file" as const) })),
        last?.items ?? null,
      ),
      null,
    );
    const doc = withLoadingFile(
      { ...blank, sheets: buildInvoiceSheets(blank) },
      { sheet, fileSheets: invoiceSheets, items, containers: sheet.containers.length ? sheet.containers : blank.containers, party, partyFromFile: true, loadingNo, series: row.series, last, partyNextNo: known?.data.partyNextNo, customer, isNew: true },
    );
    const res = await saveLoading(null, doc);
    if (!res.ok) throw new Error(res.error);
    return res.data.id;
  };

  const ready = rows.filter((r) => r.state === "ready");
  const addAll = async () => {
    let first: string | null = null;
    let added = 0;
    let failed = 0;
    setBusy("Getting today's USD rate…");
    const rate = await fetchLiveRate("USD", "CNY")
      .then((fx) => fx.rate)
      .catch(() => null);
    // Lowest number first, one after the other: a party's second loading takes its details from the first.
    for (const row of [...ready].sort((a, b) => a.series.localeCompare(b.series) || a.loading_no! - b.loading_no!)) {
      const mark = (state: State, note?: string) => setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, state, note } : r)));
      setBusy(`Adding ${row.code} (${added + failed + 1} of ${ready.length})`);
      mark("adding");
      try {
        const id = await add(row, rate);
        first ??= id;
        added++;
        mark("added");
      } catch (e) {
        failed++;
        mark("failed", e instanceof Error && e.message ? e.message : "It could not be saved");
      }
    }
    setBusy(null);
    if (!first) return void toast.error("No loading was added.");
    const text = `${added} loading${added === 1 ? "" : "s"} added.`;
    const how = `Check it and press Verify: the next one opens by itself.${rate == null ? " No live USD rate right now: type it in the USD → RMB box." : ""}`;
    // One that failed stays in the window with its reason.
    if (failed) toast.warning(`${text} ${failed} not added: see the list.`, { description: "The added ones are in the list under Not verified." });
    else {
      toast.success(text, { description: how });
      setOpen(false);
      setRows([]);
      router.push(`/loadings/${first}`);
    }
  };

  const close = () => {
    if (busy) return;
    setOpen(false);
    setRows([]);
    setUnread([]);
  };

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} title="Upload the loading files of several loadings at once (FPP321 to FPP330)">
        <Files /> Upload bulk
      </Button>
      <Modal
        open={open}
        onClose={close}
        title="Upload bulk"
        description="The loading files of several loadings at once. Each becomes its own loading, then they open one by one to check."
        size="xl"
        locked={busy != null}
        footer={
          <>
            <Button variant="outline" onClick={close} disabled={busy != null}>
              Close
            </Button>
            {rows.length ? (
              <Button onClick={addAll} loading={busy != null} disabled={!ready.length}>
                <Upload /> {ready.length ? `Add ${ready.length} loading${ready.length === 1 ? "" : "s"}` : "Nothing to add"}
              </Button>
            ) : null}
          </>
        }
      >
        <input ref={input} type="file" multiple accept={LOADING_FILE_ACCEPT} className="hidden" onChange={(e) => e.target.files?.length && void read([...e.target.files])} />
        <button
          type="button"
          disabled={busy != null}
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!busy) void read([...e.dataTransfer.files]);
          }}
          className={cn(
            "flex w-full flex-col items-center gap-1.5 rounded-xl border-2 border-dashed px-4 text-center text-sm transition-colors",
            rows.length ? "py-4" : "py-10",
            dragging ? "border-brand-500 bg-brand-50" : "border-slate-300 bg-slate-50/70 hover:border-brand-400",
          )}
        >
          {busy ? (
            <>
              <RingSpinner size={22} label="Working" />
              <span className="font-medium text-slate-800">{busy}</span>
            </>
          ) : (
            <>
              <FileUp className="size-6 text-slate-400" aria-hidden />
              <span className="font-medium text-slate-800">Drop the loading files here, or click to choose them</span>
              <span className="text-xs text-slate-500">Excel, .ods, CSV, PDF or pictures. Files with the same loading no. become one loading; of a file and its REVISED one, the REVISED is used.</span>
            </>
          )}
        </button>

        {rows.length ? (
          <div className="scroll-thin mt-4 max-h-[45vh] overflow-auto rounded-lg border border-slate-200">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Loading</th>
                  <th className="px-3 py-2 font-medium">File</th>
                  <th className="px-3 py-2 text-right font-medium">Containers</th>
                  <th className="px-3 py-2 text-right font-medium">Lines</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2">
                      <Input aria-label="Loading no." value={r.code} disabled={busy != null || r.state === "added"} onChange={(e) => setCode(r.id, e.target.value)} placeholder="FPP321" className="h-8 w-28 px-2 uppercase" />
                    </td>
                    <td className="max-w-xs px-3 py-2">
                      <div className="truncate font-medium text-slate-900" title={r.sheet.title}>
                        {r.sheet.title || r.names[0]}
                      </div>
                      <div className="truncate text-xs text-slate-500" title={r.names.join(", ")}>
                        {r.names.join(", ")}
                      </div>
                      {r.older.length ? <div className="text-xs text-amber-700">Older version not used: {r.older.join(", ")}</div> : null}
                    </td>
                    <td className="num px-3 py-2 text-right">{r.sheet.containers.length || 1}</td>
                    <td className="num px-3 py-2 text-right">{r.sheet.items.length}</td>
                    <td className="px-3 py-2">
                      <Badge tone={BADGE[r.state].tone}>
                        {r.state === "added" ? <CheckCircle2 className="size-3" /> : null}
                        {BADGE[r.state].text}
                      </Badge>
                      {r.note ? <div className="mt-0.5 text-xs text-slate-500">{r.note}</div> : r.scanned ? <div className="mt-0.5 text-xs text-slate-500">Read from a PDF or picture: check the lines</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {unread.length ? (
          <ul className="mt-3 space-y-1 text-xs text-red-700">
            {unread.map((f, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden /> {f.name}: {f.why.replace(/\.$/, "")}.
              </li>
            ))}
          </ul>
        ) : null}
      </Modal>
    </>
  );
}
