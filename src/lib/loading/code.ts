/**
 * A loading's name: its series and number, "FPP300". The user keeps more than one series (FPP and
 * others typed by hand), so the series is part of the name and a number is unique within its
 * series only.
 */

export const DEFAULT_SERIES = "FPP";
/** A series: a letter, then letters, digits or "-", up to 20 (stored in capitals). */
export const SERIES_RE = /^[A-Z][A-Z0-9-]{0,19}$/;

export const loadingCode = (l: { series?: string | null; loading_no: number }) => `${l.series || DEFAULT_SERIES}${l.loading_no || ""}`;

/**
 * What was typed as the loading's name: "FPP300", "fpp 300", "SKL-12" -> series + number; a bare
 * number keeps the current series. Null when it isn't a name (no number at the end, bad series).
 */
export function parseLoadingCode(text: string, currentSeries = DEFAULT_SERIES): { series: string; loading_no: number } | null {
  const t = text.trim().toUpperCase().replace(/\s+/g, "");
  const m = t.match(/^([A-Z][A-Z0-9-]*?)?-?(\d{1,6})$/);
  if (!m) return null;
  const series = (m[1] ?? currentSeries).replace(/-+$/, "") || currentSeries;
  const loading_no = Number(m[2]);
  if (!SERIES_RE.test(series) || loading_no < 1) return null;
  return { series, loading_no };
}

/** The loading's name at the start of a title ("FPP258 DEEPAK 3TH SHIPMENT" -> "FPP258"), else null. */
export function codeInTitle(title: string): string | null {
  const m = title.match(/^\s*([A-Za-z][A-Za-z-]{0,19}\s?\d{1,6})(?![0-9A-Za-z])/);
  return m ? m[1].replace(/\s/g, "").toUpperCase() : null;
}

/** The title with its leading name changed to `code` (or `code` put in front when it has none). */
export function titleWithCode(title: string, code: string): string {
  const t = title.trim();
  if (!t) return code;
  const at = codeInTitle(t);
  return at ? t.replace(/^\s*[A-Za-z][A-Za-z-]{0,19}\s?\d{1,6}/, code) : `${code} ${t}`;
}
