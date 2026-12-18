"use client";

import { Pencil, Plus, Ship, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog, Modal } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/page-header";
import type { ShippingCompanyRow } from "@/lib/supabase/database.types";
import { createShippingCompany, deleteShippingCompany, updateShippingCompany } from "./actions";

type FormMode = { kind: "create" } | { kind: "edit"; company: ShippingCompanyRow };

/** Add / edit a shipping company: the name and address its loadings' letterhead shows. */
function CompanyForm({ mode, onClose, onSaved }: { mode: FormMode; onClose: () => void; onSaved: (c: ShippingCompanyRow) => void }) {
  const c = mode.kind === "edit" ? mode.company : null;
  const [name, setName] = useState(c?.name ?? "");
  const [address, setAddress] = useState(c?.address ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    setErrors({});
    const input = { name, address };
    const res = c ? await updateShippingCompany(c.id, input) : await createShippingCompany(input);
    setSaving(false);
    if (!res.ok) {
      setErrors(res.fieldErrors ?? {});
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? "Saved.");
    onSaved(res.data);
    onClose();
  };

  return (
    <Modal
      open
      size="md"
      onClose={onClose}
      locked={saving}
      title={c ? "Edit shipping company" : "Add shipping company"}
      description={c?.name}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} loading={saving}>
            {c ? "Save changes" : "Add company"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label="Company name" htmlFor="sc-name" required error={errors.name}>
          <Input id="sc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={160} autoFocus />
        </Field>
        <Field label="Address" htmlFor="sc-address" error={errors.address}>
          <Textarea id="sc-address" rows={3} value={address} onChange={(e) => setAddress(e.target.value)} maxLength={500} placeholder="ADD: …" />
        </Field>
        <p className="text-xs text-slate-500">Both lines go on the letterhead (rows 1 and 2) of the Performa, ACT INV, INVOICE and Packing List of a loading that picks this company.</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** The shipping companies: add, edit, delete. */
export function ShippingCompaniesView({ rows: initial, loadError }: { rows: ShippingCompanyRow[]; loadError: string | null }) {
  const router = useRouter();
  const [rows, setRows] = useState(initial);
  const [form, setForm] = useState<FormMode | null>(null);
  const [toDelete, setToDelete] = useState<ShippingCompanyRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const runDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    const res = await deleteShippingCompany(toDelete.id);
    setDeleting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? "Deleted.");
    setRows((list) => list.filter((r) => r.id !== toDelete.id));
    setToDelete(null);
    router.refresh();
  };

  return (
    <>
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 p-4">
          <p className="text-sm text-slate-600">
            {rows.length} {rows.length === 1 ? "company" : "companies"}
          </p>
          <Button onClick={() => setForm({ kind: "create" })} data-shortcut="n" aria-keyshortcuts="N" disabled={Boolean(loadError)}>
            <Plus /> Add company
          </Button>
        </div>
        {loadError ? <p className="m-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p> : null}
        {rows.length === 0 && !loadError ? (
          <EmptyState icon={<Ship />} title="No shipping companies yet" description="Add the companies your containers are shipped with." />
        ) : rows.length ? (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr className="border-b border-slate-200">
                <th className="w-[35%] py-2.5 pr-3 pl-4 font-medium">Company</th>
                <th className="px-3 py-2.5 font-medium">Address</th>
                <th className="w-24 px-3 py-2.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((c) => (
                <tr key={c.id} className="group hover:bg-slate-50/80">
                  <td className="py-3 pr-3 pl-4 font-medium text-slate-900">{c.name}</td>
                  <td className="px-3 py-3 text-xs text-slate-600">{c.address}</td>
                  <td className="px-3 py-3">
                    <div className="flex justify-end gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                      <Button variant="ghost" size="icon-sm" title="Edit" aria-label={`Edit ${c.name}`} onClick={() => setForm({ kind: "edit", company: c })}>
                        <Pencil />
                      </Button>
                      <Button variant="ghost" size="icon-sm" title="Delete" aria-label={`Delete ${c.name}`} className="hover:bg-red-50 hover:text-red-600" onClick={() => setToDelete(c)}>
                        <Trash2 />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </Card>

      {form ? (
        <CompanyForm
          mode={form}
          onClose={() => setForm(null)}
          onSaved={(c) => {
            setRows((list) => (list.some((r) => r.id === c.id) ? list.map((r) => (r.id === c.id ? c : r)) : [...list, c].sort((a, b) => a.name.localeCompare(b.name))));
            router.refresh();
          }}
        />
      ) : null}

      <ConfirmDialog
        open={toDelete != null}
        title={`Delete ${toDelete?.name ?? ""}?`}
        message="Loadings that already show this company on their letterhead keep it."
        confirmLabel="Delete"
        loading={deleting}
        onConfirm={runDelete}
        onClose={() => setToDelete(null)}
      />
    </>
  );
}
