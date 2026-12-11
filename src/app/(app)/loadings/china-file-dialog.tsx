"use client";

import { LOADING_FILE_HINT } from "@/lib/loading/file-formats";
import { ExcelDropDialog } from "./excel-drop-dialog";

/**
 * The China loading file window: the same drop box as the quotation's Import (the user, 2026-12-07):
 * drop the file, click to choose it or paste a screenshot; it reads in place and closes when done.
 * Excel, .ods, CSV, PDF or photos / screenshots of the list; several at once (pages of one list,
 * a file per container) make one loading.
 */
export function ChinaFileDialog({ open, onClose, onFiles }: { open: boolean; onClose: () => void; onFiles: (files: File[]) => Promise<boolean | void> }) {
  return (
    <ExcelDropDialog
      open={open}
      onClose={onClose}
      onFiles={onFiles}
      title="China loading file"
      description="The China team's loading file: containers, items with their China prices and the client's details."
      prompt="Drop the China loading file here, or click to choose"
      hint={`${LOADING_FILE_HINT} · one file or several (pages of one list, a file per container) · or paste screenshots`}
      readingHint="Containers, items, prices and the client's details…"
      wrongFile="Choose the China loading file: Excel (.xlsx / .xls), .ods, CSV, PDF or a photo / screenshot."
    />
  );
}
