"use client";

import { useSearchParams } from "next/navigation";
import { Fragment, useState, type ReactNode } from "react";

let made: string | null = null;

/**
 * After the first save of a new document: its address becomes this page's with ?id=, so a reload or
 * Back opens the saved one, while the page on the screen stays exactly as it is (nothing reloads).
 */
export function keepPageAs(id: string) {
  made = id;
  window.history.replaceState(null, "", `${window.location.pathname}?id=${id}`);
}
const madeHere = (id: string | null) => id != null && id === made;

/** Starts its children afresh when the address asks for another document, but not after keepPageAs. */
export function FreshPage({ children }: { children: ReactNode }) {
  const params = useSearchParams();
  const search = params.toString();
  const [shown, setShown] = useState({ search, n: 0 });
  if (shown.search !== search) setShown({ search, n: madeHere(params.get("id")) ? shown.n : shown.n + 1 });
  return <Fragment key={shown.n}>{children}</Fragment>;
}
