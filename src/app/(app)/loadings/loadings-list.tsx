"use client";

import { CircleCheck, Search, Trash2, Truck } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { LoadingOverlay } from "@/components/ui/loading-overlay";
import { RingSpinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import type { LoadingFilters, LoadingListRow } from "@/lib/data/loadings";
import { fmtDate, fmtDateTime, fmtMoney } from "@/lib/format";
import { loadingCode } from "@/lib/loading/code";
import { deleteLoading, setLoadingVerified } from "./actions";

type Props = { rows: LoadingListRow[]; total: number; filters: LoadingFilters; loadError: string | null; verifiedReady: boolean };

const noChange = () => () => {};

export function LoadingsList({ rows, total, filters, loadError, verifiedReady }: Props) {
  const router = useRouter();
  /** Times are written by the browser: the server's clock is in another time zone. */
  const inBrowser = useSyncExternalStore(noChange, () => true, () => false);
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  /** The page is changing because of typing in the search box (no blocking loader then). */
  const [typing, setTyping] = useState(false);
  const [search, setSearch] = useState(filters.q);
  const [toDelete, setToDelete] = useState<LoadingListRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const push = (patch: Partial<Record<"q" | "page" | "size" | "verified" | "sort", string | number>>) => {
    const merged = { q: filters.q, page: filters.page, size: filters.pageSize, verified: filters.verified, sort: filters.sort, ...patch };
    const params = new URLSearchParams();
    if (merged.q) params.set("q", String(merged.q));
    if (Number(merged.page) > 1) params.set("page", String(merged.page));
    if (Number(merged.size) !== 25) params.set("size", String(merged.size));
    if (merged.verified !== "all") params.set("verified", String(merged.verified));
    if (merged.sort !== "edited") params.set("sort", String(merged.sort));
    const qs = params.toString();
    setTyping("q" in patch);
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  };

  const runDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    const res = await deleteLoading(toDelete.id);
    setDeleting(false);
    if (res.ok) {
      toast.success(res.message);
      setToDelete(null);
    } else toast.error(res.error);
  };

  /** The row whose Verified tick is being saved. */
  const [ticking, setTicking] = useState<string | null>(null);
  const toggleVerified = async (row: LoadingListRow) => {
    setTicking(row.id);
    const res = await setLoadingVerified(row.id, !row.verified_at);
    setTicking(null);
    if (res.ok) toast.success(res.message);
    else toast.error(res.error);
  };
  const filtered = Boolean(filters.q) || filters.verified !== "all";

  return (
    <Card>
      <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
          <Input
            aria-label="Search loadings"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              if (timer.current) clearTimeout(timer.current);
              const value = e.target.value;
              timer.current = setTimeout(() => push({ q: value.trim(), page: 1 }), 350);
            }}
            placeholder="Search loading no., party, client or invoice no."
            className="pl-9"
          />
          {pending && typing ? <RingSpinner size={16} className="absolute top-1/2 right-3 -translate-y-1/2 text-slate-500" label="Searching" /> : null}
        </div>
        {verifiedReady ? (
          <Select aria-label="Show" value={filters.verified} onChange={(e) => push({ verified: e.target.value, page: 1 })} className="w-full sm:w-44">
            <option value="all">All loadings</option>
            <option value="no">Not verified</option>
            <option value="yes">Verified</option>
          </Select>
        ) : null}
        <Select aria-label="Sort" value={filters.sort} onChange={(e) => push({ sort: e.target.value, page: 1 })} className="w-full sm:w-48">
          <option value="edited">Last edited first</option>
          <option value="newest">Newest loading date</option>
          <option value="oldest">Oldest loading date</option>
          <option value="number">Loading no.</option>
        </Select>
      </div>

      {loadError ? <p className="m-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p> : null}

      {pending && !typing ? <LoadingOverlay /> : null}
      <div className={cn("scroll-thin overflow-x-auto transition-opacity", pending && "opacity-60")}>
        {rows.length === 0 ? (
          <EmptyState
            icon={<Truck />}
            title={filters.verified === "no" && !filters.q ? "Every loading is verified" : filtered ? "No loadings match" : "No loadings yet"}
            description={filters.q ? "Try another search." : undefined}
            action={
              !filtered ? (
                <ButtonLink href="/loadings/new">
                  <Truck /> New loading
                </ButtonLink>
              ) : null
            }
          />
        ) : (
          <table className="w-full min-w-[1100px] text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr className="border-b border-slate-200">
                <th className="px-4 py-2.5 font-medium">Loading</th>
                <th className="px-3 py-2.5 font-medium">Party</th>
                <th className="px-3 py-2.5 font-medium">Client</th>
                <th className="px-3 py-2.5 text-right font-medium">Containers</th>
                <th className="px-3 py-2.5 text-right font-medium">Items amount</th>
                <th className="px-3 py-2.5 text-right font-medium">Total CNF</th>
                <th className="px-3 py-2.5 font-medium">Last edited</th>
                {verifiedReady ? <th className="px-3 py-2.5 font-medium">Verified</th> : null}
                <th className="px-4 py-2.5 text-right font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.id} className="group hover:bg-slate-50/80">
                  <td className="px-4 py-3">
                    <Link href={`/loadings/${row.id}`} className="font-semibold text-brand-700 hover:text-brand-800 hover:underline">
                      {loadingCode(row)}
                    </Link>
                    <div className="text-xs text-slate-500">
                      {fmtDate(row.loading_date)}
                      {row.invoice_no ? ` · ${row.invoice_no}` : ""}
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <div className="font-medium text-slate-900">{row.party || "—"}</div>
                    <div className="max-w-xs truncate text-xs text-slate-500" title={row.title}>
                      {row.title}
                    </div>
                  </td>
                  <td className="max-w-[16rem] truncate px-3 py-3 text-slate-600" title={row.customer_name}>
                    {row.customer_name || "—"}
                  </td>
                  <td className="num px-3 py-3 text-right">{Array.isArray(row.containers) ? row.containers.length : 0}</td>
                  <td className="num px-3 py-3 text-right text-slate-600">{fmtMoney(row.items_total)}</td>
                  <td className="num px-3 py-3 text-right font-semibold">
                    <span className="mr-1 text-xs font-normal text-slate-500">{row.currency}</span>
                    {fmtMoney(row.grand_total)}
                  </td>
                  <td className="num px-3 py-3 text-xs whitespace-nowrap text-slate-600">
                    {inBrowser ? fmtDateTime(row.updated_at) || "—" : null}
                  </td>
                  {verifiedReady ? (
                    <td className="px-3 py-3">
                      <button
                        type="button"
                        disabled={ticking === row.id}
                        aria-pressed={Boolean(row.verified_at)}
                        aria-label={`${loadingCode(row)} verified`}
                        title={row.verified_at ? "Click to mark it not verified" : "Click to mark it verified"}
                        onClick={() => void toggleVerified(row)}
                        className="rounded-full disabled:opacity-50"
                      >
                        <Badge tone={row.verified_at ? "green" : "amber"}>
                          {row.verified_at ? <CircleCheck className="size-3" /> : null}
                          {row.verified_at ? "Verified" : "Not verified"}
                        </Badge>
                      </button>
                    </td>
                  ) : null}
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1">
                      <ButtonLink href={`/loadings/${row.id}`} variant="outline" size="sm">
                        Open
                      </ButtonLink>
                      <Button variant="ghost" size="icon-sm" title="Delete" aria-label={`Delete ${loadingCode(row)}`} className="hover:bg-red-50 hover:text-red-600" onClick={() => setToDelete(row)}>
                        <Trash2 />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Pagination page={filters.page} pageSize={filters.pageSize} total={total} noun={total === 1 ? "loading" : "loadings"} onPage={(page) => push({ page })} onPageSize={(size) => push({ size, page: 1 })} />

      <ConfirmDialog
        open={toDelete != null}
        title={`Delete loading ${toDelete ? loadingCode(toDelete) : ""}?`}
        message="This cannot be undone."
        confirmLabel="Delete"
        loading={deleting}
        onConfirm={runDelete}
        onClose={() => setToDelete(null)}
      />
    </Card>
  );
}
