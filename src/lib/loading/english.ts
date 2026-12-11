/**
 * Chinese notes of the China side, in English for the client's sheets (the user, 2026-12-07:
 * "some time still the chinese comes in the notes"). The words the China files use are put in
 * English; anything else in Chinese is left out. Used where the sheets are SHOWN and downloaded
 * (Sheet1, INVOICE, Packing List): the saved lines keep their text, so prices and the inventory
 * still find the item exactly as before (itemKey() ignores the Chinese).
 */

/** Phrases first, longest first, so "白点标记" is not read as "标记". */
const PHRASES: [RegExp, string][] = [
  [/最薄厚度不低于/g, "MIN. THICKNESS "],
  [/白点标记/g, "WHITE DOT MARKING"],
  [/做标记/g, "WITH MARKING"],
  [/不带螺纹/g, "WITHOUT THREAD"],
  [/带螺纹/g, "WITH THREAD"],
  [/中心距/g, "C-C "],
  [/纯无缝/g, "PURE SEAMLESS"],
  [/无缝/g, "SEAMLESS"],
  [/不焊接/g, "NOT WELDED"],
  [/口径/g, "BORE "],
  [/以上/g, " & ABOVE"],
  [/标准/g, "STANDARD"],
  [/高(?=\s*\d)/g, "H "],
  [/(\d)\s*片/g, "$1 PCS"],
  [/厚/g, "THICK"],
];

/** Chinese and full-width characters (the same range itemKey() ignores). */
const CJK = /[　-〿㐀-鿿豈-﫿＀-￯]/;
const CJK_ALL = new RegExp(CJK.source, "g");

/** Full-width signs written in Chinese text, as plain ones. */
const WIDE: Record<string, string> = { "（": "(", "）": ")", "：": ":", "，": ",", "、": ",", "～": "~", "　": " " };

const translate = (s: string) => PHRASES.reduce((t, [re, to]) => t.replace(re, to), s);

/** Text without Chinese: the China side's words in English ("219X5.75MM 做标记" -> "219X5.75MM WITH MARKING"). */
export function englishText(text: string): string {
  if (!text || !CJK.test(text)) return text;
  let s = text;
  for (const [from, to] of Object.entries(WIDE)) s = s.split(from).join(to);
  // A bracket with Chinese that has no English here ("(卡6)") goes as a whole, as itemKey() reads it.
  s = s.replace(/\(([^()]*)\)/g, (all, inner: string) => {
    if (!CJK.test(inner)) return all;
    const en = translate(inner);
    return CJK.test(en) ? " " : `(${en.trim()})`;
  });
  return translate(s)
    .replace(CJK_ALL, " ")
    .replace(/\(\s*\)/g, "")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** A NOTE / LENGTH cell in English: 标准 -> STANDARD, the rest as englishText. */
export const englishNote = (note: string): string => englishText(note);
