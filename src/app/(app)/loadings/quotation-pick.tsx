"use client";

import { FilePlus2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { LOADING_FILE_HINT } from "@/lib/loading/file-formats";
import { ExcelDropDialog } from "./excel-drop-dialog";

/**
 * "Add quotation" (the user, 2026-12-07): the quotation as it was SENT to the client, dropped in as
 * a file (Excel, .ods, CSV, PDF or a photo / screenshot). The panel's saved quotation is not picked any more: the user often rounds its
 * figures in Excel after downloading it, so the file has the real prices. Its lines come in when
 * the sheet is empty, and its prices are used for the items the party never had.
 */
export function AddQuotationButton({ onFiles, busy }: { onFiles: (files: File[]) => Promise<boolean | void>; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} loading={busy} data-shortcut="q" aria-keyshortcuts="Q" title="Add the quotation sent to the client (its Excel file, PDF or a photo): its lines and prices">
        <FilePlus2 /> Add quotation
      </Button>
      <ExcelDropDialog
        open={open}
        onClose={() => setOpen(false)}
        onFiles={onFiles}
        title="Add quotation"
        description="The quotation as you sent it to the client (rounded prices and all): its lines come in when the sheet is empty, and its prices are used for items the party never had."
        prompt="Drop the quotation here, or click to choose"
        hint={`${LOADING_FILE_HINT} · the panel's quotation download, edited or not, or your own quotation · several pages at once · or paste screenshots`}
        readingHint="Items, quantities and prices…"
        wrongFile="Choose the quotation: Excel (.xlsx / .xls), .ods, CSV, PDF or a photo / screenshot."
      />
    </>
  );
}
