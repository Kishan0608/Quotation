"use client";

import { FileUp } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/ui/dialog";
import { RingSpinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import { LOADING_FILE_ACCEPT, loadingFileKind } from "@/lib/loading/file-formats";

/**
 * A window with the quotation Import's drop box for loading files: Excel, .ods, CSV, PDF or
 * pictures (the user, 2026-12-07: "not just Excel"), one or several at once (several screenshots of
 * one list, a file per container). Drop them, click to choose them, or paste screenshots (Ctrl+V);
 * they read in place (the window can't be closed meanwhile) and it closes when done.
 */
export function ExcelDropDialog({
  open,
  onClose,
  onFiles,
  title,
  description,
  prompt,
  hint,
  readingHint,
  wrongFile,
}: {
  open: boolean;
  onClose: () => void;
  /** The files to read, in the order given; resolves when they are read (true: close the window). */
  onFiles: (files: File[]) => Promise<boolean | void>;
  title: string;
  description: string;
  /** "Drop the … here, or click to choose". */
  prompt: string;
  /** Under the prompt: what file it takes. */
  hint: string;
  /** Under "Reading <file>": what is being read. */
  readingHint: string;
  /** When none of the dropped files is one the panel reads. */
  wrongFile: string;
}) {
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const read = async (dropped: File[]) => {
    // The same file twice (dropped again, or chosen from two folders) is read once.
    const seen = new Set<string>();
    const files = dropped.filter((f) => {
      const key = `${f.name}|${f.size}|${f.lastModified}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const usable = files.filter((f) => loadingFileKind(f.name, f.type) != null);
    if (!usable.length) {
      toast.error(wrongFile);
      return;
    }
    const other = files.length - usable.length;
    if (other) toast.message(`${other} file${other === 1 ? " isn't" : "s aren't"} a kind the panel reads and ${other === 1 ? "was" : "were"} left out.`);
    setReading(usable.length === 1 ? usable[0].name || "the picture" : `${usable.length} files`);
    try {
      const close = await onFiles(usable);
      if (close !== false) onClose();
    } finally {
      setReading(null);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!reading) void read(Array.from(e.dataTransfer.files ?? []));
  };

  // Screenshots pasted while the window is open (Ctrl+V) are read like dropped pictures.
  const onPaste = useEffectEvent((e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length || reading) return;
    e.preventDefault();
    const named = files.map((f, i) => (f.name ? f : new File([f], `screenshot-${i + 1}.${f.type.split("/")[1] || "png"}`, { type: f.type })));
    void read(named);
  });
  useEffect(() => {
    if (!open) return;
    const listener = (e: ClipboardEvent) => onPaste(e);
    window.addEventListener("paste", listener);
    return () => window.removeEventListener("paste", listener);
  }, [open]);

  return (
    <Modal open={open} onClose={() => !reading && onClose()} title={title} description={description} size="lg" locked={reading != null}>
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-14 text-center transition-colors",
          dragging ? "border-brand-500 bg-brand-50" : "border-slate-300 hover:border-brand-400 hover:bg-slate-50",
          reading && "pointer-events-none",
        )}
      >
        {reading ? <RingSpinner size={40} className="text-brand-600" /> : <FileUp className="size-10 text-slate-400" />}
        <div>
          <p className="text-sm font-semibold text-slate-800">{reading ? `Reading ${reading}` : prompt}</p>
          <p className="mt-1 text-xs text-slate-500">{reading ? readingHint : hint}</p>
        </div>
        <input
          ref={input}
          type="file"
          accept={LOADING_FILE_ACCEPT}
          multiple
          className="sr-only"
          disabled={reading != null}
          onChange={(e) => {
            const chosen = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (chosen.length) void read(chosen);
          }}
        />
        {!reading ? (
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white">
            <FileUp className="size-3.5" /> Choose files
          </span>
        ) : null}
      </label>
    </Modal>
  );
}
