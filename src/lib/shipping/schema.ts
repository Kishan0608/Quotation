import { z } from "zod";
import { optText, reqText } from "../validation";

/** A company the containers are shipped with (Masters > Shipping companies). */
export const shippingCompanySchema = z.object({
  name: reqText(160, "Company name"),
  address: optText(500),
});

export type ShippingCompanyInput = z.infer<typeof shippingCompanySchema>;

/** A shipping company as the loading page gets it. */
export type ShippingCompanyPick = { id: string; name: string; address: string | null };

/** The same company however its name is spaced or capitalised. */
export const companyKey = (name: string) => name.trim().replace(/\s+/g, " ").toUpperCase();

const titleCase = (w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

/**
 * The short name the loading's picker box shows (the user, 2026-12-18: "Yiwu" and "Cangzhou"; the
 * full name shows in its list): the name's first word, more words while another company starts the
 * same way.
 */
export function shortCompanyName(name: string, all: readonly { name: string }[] = []): string {
  const words = name.trim().split(/[\s,.]+/).filter(Boolean);
  if (!words.length) return name.trim();
  const others = all.map((c) => companyKey(c.name)).filter((k) => k !== companyKey(name));
  let n = 1;
  while (n < words.length && others.some((k) => k.split(/[\s,.]+/).slice(0, n).join(" ") === words.slice(0, n).join(" ").toUpperCase())) n++;
  return words.slice(0, n).map(titleCase).join(" ");
}
