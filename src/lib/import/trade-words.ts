import { PIPE_CHART } from "@/lib/pipe/chart-data";
import { SCHEDULES } from "@/lib/pipe/schedules";
import { parseNpsValue } from "@/lib/pipe/sizes";

/**
 * A line the way customers write it, in the inventory's own words: "MS ELBOW 2" SCH 40",
 * "2" SCH40 90 DEG LR ELBOW BW", "ELBOW 50 NB SCHEDULE 40" and "ELBOW 2" S40" are all 2"XSCH40;
 * "2" SCH40 EQUAL TEE" is 2"XSCH40 TEE, "6" SCH 40 PIPE CAP" 6"XSCH40 CAP. The inventory writes a
 * 90° long-radius elbow with no word at all, so these words made every such line red (17 of the
 * usual enquiries, 2026-12-24). What is left ("ISI MARKED", "A234 WPB") is the customer's note - and
 * when it could make it another item (an alloy, a thread, an angle nobody stocks), the line is not sure.
 */
export type TradeLine = {
  /** The item in the inventory's words. */
  text: string;
  /** What else the line says ("A234 WPB", "ISI MARKED"). */
  note: string;
  /** A length in mm the line gives ("300MM"). */
  length?: string;
  /** Words the usual item doesn't cover, or that nobody here knows: the line is never sure with one. */
  odd: string[];
};

const FRACTION = String.raw`\d+[\s-]\d\/\d|\d*\d\/\d`;
const INCH = String.raw`(?:${FRACTION}|\d+(?:\.\d+)?)\s*"`;
const HAS_INCH = new RegExp(INCH);
const OD_WALL = /(?<![\d.\/])\d{2,4}(?:\.\d+)?\s*X\s*\d+(?:\.\d+)?\s*MM\b/;
const SIZE = new RegExp(String.raw`(?<![\d.\/])${INCH}(?:\s*X\s*${INCH}){0,2}|${OD_WALL.source}`, "g");
const SCHEDULE = /(?<![A-Z0-9])(?:SCH\s*[-.\/]?\s*\d{2,3}S?|STD|XX?S)(?![A-Z0-9])/;
const WALL = /(?<![A-Z0-9])(?:SCH\s*[-.\/]?\s*(\d{2,3}S?|STD|XXS|XS)|S\s*[-.\/]?\s*((?:10|20|30|40|60|80|100|120|140|160)S?)|(STD|XXS|XS))(?![A-Z0-9])|(?<![A-Z0-9.])(\d{1,2}(?:\.\d+)?)\s*MM(?:\s*(?:THK|THICK(?:NESS)?|WALL))?\b/;

/** What is not a butt-weld elbow, tee, reducer or cap: read as it is written, and only ever the same goods. */
const OTHER_GOODS =
  /\b(FLANGE|FLG|PIPE|TUBE|COUPLING|NIPPLE|SOCKET|UNION|PLUG|STUB|CROSS|SWAGE|PLATE|BUSH|BUSHING|VALVE|GASKET|BOLT|NUT|STUD|WASHER|CLAMP|HOSE|STRAINER|ROD|CHANNEL|BEAM|ADAPTOR|ADAPTER|SADDLE|BOSS|NOZZLE|(?:WELD|SOCK|THREAD|ELB|LATR|NIP)?OLET)(?:S|ES)?\b/g;
/** The goods a name says it is, in one form ("FLANGES" -> FLANGE); "PIPE FITTINGS", "PIPE CAP" are no pipe. */
export function goodsOf(text: string): Set<string> {
  const t = text.toUpperCase().replace(PIPE_OF, " ");
  return new Set([...t.matchAll(OTHER_GOODS)].map((m) => (m[1] === "FLG" ? "FLANGE" : m[1] === "BUSHING" ? "BUSH" : m[1])));
}
const PIPE_OF = /\bPIPE\s*(?=FITTINGS?\b|(?:END\s*)?CAPS?\b|ELB?OWS?\b|BENDS?\b|TEES?\b|REDUCERS?\b)/g;

/** A steel the usual carbon-steel item is not. Null when the text names none (or plain carbon steel). */
export function materialOf(text: string): string | null {
  const t = text.toUpperCase();
  if (/STAINLESS|(?<![A-Z.])S\.?S\.?(?![A-Z]|\s*-?\s*400\b)|\bSS\s*-?\s*3\d\d|\bDUPLEX\b|\bA\s*-?\s*(?:403|312|213)\b|\b(?:WP|TP|F)\s*-?\s*3(?:04|10|16|17|21|47)|(?<![\d.X×/]\s?)\b3(?:04|16|21|47)(?:L|H|TI|LN)?\b(?!\s*(?:MM|["”″.\d]|X\s*\d))/.test(t)) return "stainless steel";
  if (/\bALLOY\b|\bCR\s*-?\s*MO\b|\b\d*CR\d*MO\w*|(?<![A-Z])WP\s*-?\s*(?:1|5|9|11|12|22|91|92)(?!\d)|(?<=\S[\s,/-]+)P\s*-?\s*(?:11|12|22|91|92)\b|\bA\s*-?\s*335\b|\b(?:A\s*-?\s*182|GR\.?)\s*-?\s*F\s*-?\s*(?:5|9|11|12|22|91)\b/.test(t)) return "alloy steel";
  if (/(?<![A-Z])WPL\s*-?\s*\d|\bL\.?T\.?C\.?S\b|\bA\s*-?\s*(?:420|333|350)\b|\bLF\s*-?\s*2\b/.test(t)) return "low-temperature steel";
  if (/\bWPHY\s*-?\s*\d|\bA\s*-?\s*860\b/.test(t)) return "high-yield steel";
  if (/\b(?:HDPE|U?PVC|CPVC|PPR|GRP|FRP|BRASS|COPPER|BRONZE|ALUMINI?UM|INCONEL|MONEL|HASTELLOY|TITANIUM|CAST\s*IRON|DUCTILE)\b/.test(t)) return t.match(/\b(?:HDPE|U?PVC|CPVC|PPR|GRP|FRP|BRASS|COPPER|BRONZE|ALUMINI?UM|INCONEL|MONEL|HASTELLOY|TITANIUM|CAST\s*IRON|DUCTILE)\b/)![0].toLowerCase();
  return null;
}

/** Threads, other joints, odd shapes: another item, whatever its size (also in a sentence, where unknown words are only talk). */
const BARRED =
  /^(?:THD|THREAD(?:ED)?|SCREW(?:ED)?|SCRD|NPT|BSPT?|SW|SOCKET|SOCKETWELD|MITRED?|MITERE?D?|SEGMENT(?:ED|AL)?|FABRICATED|LATERAL|BARRED|SPLIT|FLANGED|LINED|RUBBER|LINING|GROOVED|VICTAULIC|FORGED|CASTED|CAST|CLADDED|CLAD|HALF|QUARTER|SPECIAL|\d{3,5}#|\d+(?:\.\d+)?°)$/;

/** Words that leave the item what it is: plain steel and its standards, the weld end, marks, finish, papers and packing. */
const HARMLESS = new RegExp(
  `^(?:${[
    "CS|MS|A|SA|ASTM|ASME|ANSI|ASA|API|5L|DIN|EN|IS|ISO|BS|GB|JIS|IBR|NON|NONIBR|CLASS|MEDIUM|HEAVY|LIGHT|ERW|WELDED|SEMI|NOT",
    "(?:ASTM-?|ASME-?)?S?A-?(?:234|105|106|53|672)[MN]?(?:-?(?:GR)?\\.?-?(?:WP)?-?B)?|WP-?B-?[SW]?|GR\\.?-?B?|GRADE|B|Q-?235B?|Q-?345B?|ST-?\\d+(?:\\.\\d)?|C20|20#|B-?16\\.?(?:9|28|25|5)?|B-?36\\.?(?:10|19)?M?|IS[:-]?\\d+|1239|3589|2062|14383|10253(?:-\\d)?|12459|PART|PT|SPEC(?:S|IFICATIONS?)?|STANDARDS?|AS|PER|TO|ACC|ACCORDING",
    "MAKE|MADE|BRAND|TYPE|QUALITY|GOOD|BEST|FIRST|PRIME|NEW|FRESH|REPUTED|REGULAR|COMMERCIAL|IMPORTED|INDIAN?|CHINA|CHINESE|ORIGIN|ISI|ISO|MARK(?:ED|ING)?|LOGO|STAMP(?:ED)?|PUNCHED",
    "BLACK|PAINT(?:ED|ING)?|VARNISH(?:ED)?|COAT(?:ED|ING)?|OILED|EPOXY|GALVANI[SZ](?:ED|ING|E)|GALV|GI|HDG|HOT|DIP(?:PED)?|FINISH(?:ED)?|SURFACE|SHOT|BLAST(?:ED)?|RED|OXIDE",
    "ENDS?|BEVEL(?:L?ED)?|BE|WELD|WELDABLE|BUTT|BUTTWELD|FITTINGS?|ITEMS?|MATERIAL|MATL?|MOC|SIZE|WALL|THK|THICK(?:NESS)?|SCHEDULE|ANGLE|RADIUS|LONG|DEG|DEGREES?|OD|NB|DIA|INCH|IN|WT|MM|LENGTH|LG|L|PRESSED|FORMED|PUSHED|MANDREL",
    "WITH|WITHOUT|FOR|AND|OR|THE|OF|ON|AT|BY|FROM|ALL|EACH|ONLY|OUR|YOUR|SITE|PROJECT|USE",
    "M?TC|TEST(?:ED|ING)?|CERT(?:IFICATE|S)?|REPORT|3\\.[12]B?|DELIVERY|DATE|URGENT|REQ(?:UIRED|D)?|CODE|REF|NOS?|PCS?|PIECES?|QTY|EA|UNITS?|HSN|SAC|7307\\d*",
    "PACK(?:ED|ING)?|LOOSE|WOODEN|PLY|BOX(?:ES)?|CASES?|CARTONS?|PALLETS?|BAGS?|BUNDLES?|BULK",
    "\\d{5,}|0\\d+|[A-Z]{2,5}-?\\d{4,}|\\d{1,2}[.\\/-]\\d{1,2}[.\\/-]\\d{2,4}",
  ].join("|")})$`,
);
/** Words that say nothing at all once the item is read: the plain steel, the weld end, the usual radius and angle. */
const PLAIN =
  /\bB\s*\/\s*W\b|\bBW\b|\bBUTT\s*-?\s*WELD(?:ED|ING)?\b|(?<![A-Z.])M\.?\s?S\.?(?![A-Z])|(?<![A-Z.])C\.?\s?S\.?(?![A-Z])|\bMILD\s*STEEL\b|\bCARBON\s*STEEL\b|\bL\.?R\.?(?![A-Z])|\bLONG\s*RADIUS\b|\bR\s*[=-]?\s*1\.5\s*D\b|\b1\.5\s*D\b|\b(?:PIPE\s*)?FITTINGS?\b/g;

/** A nominal bore (DN, NB) in inches as the chart writes it: 50 -> 2, 40 -> 1 1/2. */
const ofBore = (n: string) => PIPE_CHART.find((r) => r[2] === Number(n))?.[0] ?? null;
const isNps = (n: string) => PIPE_CHART.some((r) => r[1] === parseNpsValue(n));
const npsOf = (inch: string) => parseNpsValue(inch.replace(/\s*"\s*$/, "").replace(/(\d)\s+(?=\d\/\d)/, "$1 ").trim());

/**
 * The sizes of a line in the inventory's two forms: inches (50 NB, DN50, "50MM" with a schedule, a
 * bare 1/2 or 4X2 TEE -> with the inch mark) and OD x wall in mm (OD 114 X 3.5 THK, 114MM X 3.5MM ->
 * 114X3.5MM). A size said twice (2" (50 NB)) is one; "2.0"" is 2", "3.50 MM" 3.5MM.
 */
export function plainSizes(line: string): string {
  let t = line.replace(/(\d)\.0+(?=\s*(?:["X×*]|MM\b|IN\b|INCH|SCH|$))/gi, "$1").replace(/(\.\d*?[1-9])0+(?=\s*(?:MM\b|"|X))/gi, "$1");
  const scheduled = SCHEDULE.test(t.toUpperCase());
  // 100 X 50 NB; 100 X 50 MM next to a schedule (never an OD x wall: that wall would be 15 mm and more).
  t = t.replace(/(?<![\d.\/"X×*])(\d{2,3})\s*(?:MM)?\s*(?:N\.?\s?B\.?)?\s*[X×*]\s*(\d{2,3})\s*(MM\s*N\.?\s?B\b\.?|N\.?\s?B\b\.?|MM\b)(?!\s*[X×*]\s*\d)/gi, (w: string, a: string, b: string, unit: string) => {
    const [p, q] = [ofBore(a), ofBore(b)];
    return p && q && (/B/i.test(unit) || scheduled) ? `${p}" X ${q}"` : w;
  });
  t = t.replace(/\bD\.?N\.?\s*-?\s*(\d{2,4})\s*[X×*]\s*(?:D\.?N\.?\s*-?\s*)?(\d{2,4})(?![\d.]|\s*MM)/gi, (w: string, a: string, b: string) => (ofBore(a) && ofBore(b) && Number(b) >= 15 ? `${ofBore(a)}" X ${ofBore(b)}"` : w));
  t = t.replace(/\bD\.?N\.?\s*-?\s*(\d{2,4})\b(?!\s*\.\d)|(?<![\d.\/"X×*])(\d{2,4})\s*(?:MM\s*)?N\.?\s?B\b\.?/gi, (w: string, a?: string, b?: string) => {
    const n = ofBore(a ?? b ?? "");
    return n ? `${n}"` : w;
  });
  // OD 114 X 3.5 THK, 114 OD X 3.5, 114MM X 3.5MM, Ø114 X 3.5; "ELBOW 48 X 2.5" too (24X4 of a tee or a reducer may be inches).
  const bareMm = /\bELB|\bELL\b|\bCAPS?\b/i.test(t) && !HAS_INCH.test(t.toUpperCase());
  t = t.replace(
    /((?:\bO\.?\s?D\.?|Ø|ø|\bDIA\.?)\s*[:=-]?\s*)?(?<![\d.\/"X×*])(\d{2,4}(?:\.\d+)?)(\s*MM)?(\s*O\.?\s?D\b\.?)?\s*[X×*]\s*(\d{1,2}(?:\.\d+)?)(?![\d.\/]|\s*")(\s*MM\b)?(\s*(?:THK|THICK(?:NESS)?|W\.?T|WALL)\b\.?)?/gi,
    (w: string, before: string | undefined, od: string, mm: string | undefined, after: string | undefined, wall: string, mm2: string | undefined, thk: string | undefined) =>
      (before || mm || after || mm2 || thk || (bareMm && Number(od) >= 20 && Number(wall) >= 1.2 && Number(wall) <= Number(od) * 0.2)) && !scheduled && Number(od) >= 10 && Number(wall) <= Number(od) * 0.3 ? `${od}X${wall}MM` : w,
  );
  const up = t.toUpperCase();
  if (!HAS_INCH.test(up) && !OD_WALL.test(up)) {
    // 50MM next to a schedule is the nominal bore; 1/2 and 1 1/2 are always inches; 2 SCH 40 too.
    if (scheduled) t = t.replace(/(?<![\d.\/"X×*])(\d{2,4})\s*MM\b(?!\s*[X×*])/i, (w: string, n: string) => (ofBore(n) ? `${ofBore(n)}"` : w));
    if (!HAS_INCH.test(t.toUpperCase())) t = t.replace(new RegExp(String.raw`(?<![\d.\/])(${FRACTION})(?![\d\/]|\s*MM)`, "g"), (w: string) => (isNps(w) ? `${w}"` : w));
    if (/\bTEES?\b|\bREDUC|\bCONC?\b|\bECC\b|CENTRIC/i.test(t) && !HAS_INCH.test(t.toUpperCase())) {
      t = t.replace(/(?<![\d.\/"])(\d{1,2}(?:\.\d+)?)\s*[X×*]\s*(\d{1,2}(?:\.\d+)?)(?![\d.\/"]|\s*MM|\s*[X×*])/i, (w: string, a: string, b: string) => (isNps(a) && isNps(b) && Number(b) <= Number(a) && (scheduled || Number(b) > Number(a) * 0.2) ? `${a}" X ${b}"` : w));
    }
    if (scheduled && !HAS_INCH.test(t.toUpperCase())) t = t.replace(/(?<![\d.\/"X×*]|SCH\s?|[A-Z]-?)(\d{1,2}(?:\.\d+)?)(?=\s*[X×*-]?\s*(?:SCH\s*\d|STD\b|XX?S\b))/i, (w: string, n: string) => (isNps(n) ? `${w}"` : w));
  }
  // The same size said twice: 2" (50 NB) is 2".
  return t.replace(new RegExp(String.raw`(?<![\d.\/])(${INCH})\s*[(\/,-]?\s*(${INCH})\s*\)?(?!\s*[X×*])`, "gi"), (w: string, a: string, b: string) => (npsOf(a) != null && npsOf(a) === npsOf(b) ? `${a} ` : w));
}

/** The wall of a schedule at a size, from the pipe chart (null: not there). */
function chartWall(size: string, schedule: string): number | null {
  const row = PIPE_CHART.find((r) => r[1] === npsOf(size));
  const i = SCHEDULES.findIndex((s) => s.code === schedule.replace(/^SCH/, ""));
  return row && i >= 0 ? (row[4][i] ?? null) : null;
}

/** A plain flange, its size and class in any order: 2" FLANGE 150#. One that names its type or face (SORF, WN, BLIND) is read as written. */
function flangeLine(t: string): TradeLine | null {
  const sizes = [...t.matchAll(new RegExp(String.raw`(?<![\d.\/])${INCH}`, "g"))];
  const cls = t.match(/\bCL(?:ASS)?\s*[-.]?\s*(150|300|400|600|900|1500|2500)\b\s*#?|\b(150|300|400|600|900|1500|2500)\s*(?:#|LBS?\b)/);
  if (sizes.length !== 1 || !cls) return null;
  const rest = t.replace(sizes[0][0], " ").replace(cls[0], " ").replace(/\bFL(?:AN)?GE?S?\b/g, " ").replace(PLAIN, " ");
  const words = tokens(rest);
  if (words.some((w) => !HARMLESS.test(w))) return null;
  return { text: `${sizes[0][0].replace(/\s+/g, "")} FLANGE ${cls[1] ?? cls[2]}#`, note: words.join(" "), odd: [] };
}

const tokens = (t: string) =>
  t
    .replace(/\b\d{1,2}([.\/-])\d{1,2}\1\d{2,4}\b/g, (d) => d.replace(/\//g, "-"))
    .split(/[\s,;:()（）\[\]{}|\/]+|(?<=\D)\.(?=\s|$)/)
    .map((w) => w.replace(/^[-–—./+&]+|[-–—./+&]+$/g, ""))
    .filter((w) => /[A-Z0-9]/.test(w) && w !== "X");

/** `vocabulary`: the words of the inventory's own names (CTW, OIL, SMLS): a line's word among them stays in its name. */
export function tradeLine(line: string, vocabulary: ReadonlySet<string>): TradeLine | null {
  let t = ` ${line.toUpperCase().replace(/[×*]/g, "X").replace(/[”“″]/g, '"').replace(/\s+/g, " ").trim()} `.replace(PIPE_OF, " ");
  const goods = goodsOf(t);
  if (goods.size === 1 && goods.has("FLANGE")) return flangeLine(t);
  if (goods.size) return null;
  t = t.replace(/\bEXTRA\s*(?:HEAVY|STRONG)\b/g, "XS").replace(/\bSTD\.?\s*W(?:EIGH)?T\b\.?/g, "STD");
  // The X between a size and its wall ("2"XSCH40", "2" X 4.5MM"); 12"XXS is X + XS, as the inventory writes it.
  t = t.replace(/"\s*X\s*(?=SCH|STD|XX?S\b|S\s*[-.\/]?\s*\d{2,3}S?\b)/g, '" ').replace(/"\s*X\s*(?=\d+(?:\.\d+)?\s*MM\b)/g, '" ');
  // The same pipe said in inches and in mm: 3" (89X4.25MM) is 89X4.25MM; 2" SCH 40 (60.3 X 3.91) and 2" (60.3 MM OD) SCH 40 are 2" SCH 40.
  const scheduled = SCHEDULE.test(t);
  let sizes = [...t.matchAll(SIZE)];
  if (sizes.length === 2) {
    const inch = sizes.find((m) => /^[^X]*"$/.test(m[0]));
    const mm = sizes.find((m) => /MM$/.test(m[0]));
    const od = mm && Number(mm[0].split("X")[0]);
    const chart = inch && PIPE_CHART.find((r) => r[1] === npsOf(inch[0]));
    if (inch && mm && od && chart && !scheduled && Math.abs(od - chart[3]) <= Math.max(3.5, chart[3] * 0.045)) {
      t = t.replace(inch[0], " ");
      sizes = [mm];
    }
  }
  if (scheduled && sizes.length) {
    const chart = PIPE_CHART.find((r) => r[1] === npsOf(sizes[0][0].split("X")[0]));
    const wallMm = chart && chartWall(sizes[0][0].split("X")[0], (t.match(SCHEDULE)?.[0] ?? "").replace(/[\s./-]/g, ""));
    if (chart)
      t = t.replace(/(?:\bO\.?\s?D\.?\s*[:=-]?\s*)?(?<![\d.\/"])(\d{2,4}(?:\.\d+)?)(\s*MM)?(\s*O\.?\s?D\b\.?)?(?:\s*X\s*(\d{1,2}(?:\.\d+)?)(?:\s*MM)?(?:\s*THK\b)?)?(?![\d."\/])/g, (w: string, od: string, unit?: string, word?: string, thk?: string) =>
        Math.abs(Number(od) - chart[3]) <= Math.max(1, chart[3] * 0.006) && (thk ? wallMm != null && Math.abs(Number(thk) - wallMm) <= 0.15 : unit || word || /^\s*O/.test(w)) ? " " : w,
      );
    sizes = [...t.matchAll(SIZE)];
  }
  if (sizes.length !== 1) return null;
  let size = sizes[0][0].replace(/\s*X\s*/g, "X").replace(/\s+"/g, '"').replace(/\s*MM$/, "MM");
  t = t.replace(sizes[0][0], " ");
  const odd: string[] = [];
  let wall = "";
  if (!/MM$/.test(size)) {
    const m = t.match(WALL);
    if (m) {
      wall = m[4] ? `X${m[4]}MM` : `X${/^\d/.test(m[1] ?? m[2] ?? "") ? "SCH" : ""}${m[1] ?? m[2] ?? m[3]}`;
      t = t.replace(m[0], " ");
    }
  }

  const has = (re: RegExp) => {
    if (!re.test(t)) return false;
    t = t.replace(re, " ");
    return true;
  };
  const inches = /"/.test(size) ? size.split("X") : [];
  let kind = "";
  let elbow = false;
  if (has(/\b(?:U\s*-?\s*|RETURN\s*)BENDS?\b/)) kind = " 180°";
  else if (/\bBENDS?\b/.test(t)) {
    const radius = t.match(/\b([2-9])\s*D\b/)?.[1];
    if (!radius) return null;
    has(/\bBENDS?\b/);
    has(/\bR?\s*=?\s*[2-9]\s*D\b/);
    kind = ` ${radius}D BEND`;
  } else if (has(/\bTEES?\b/)) {
    kind = " TEE";
    const reducing = has(/\bUN\s*-?\s*EQ(?:UA)?L?\b\.?|\bREDUC(?:ING|ED|ER)?\b|\bRED\b\.?/);
    const equal = !reducing && has(/\bEQ(?:UA)?L?\b\.?|\bSTRAIGHT\b/);
    // 2" X 2" X 2" is the equal tee, 4" X 4" X 2" the 4" X 2" one.
    if (inches.length === 3 && npsOf(inches[0]) !== npsOf(inches[1])) return null;
    const branch = inches[inches.length - 1];
    if (inches.length > 1) size = npsOf(inches[0]) === npsOf(branch) ? inches[0] : `${inches[0]}X${branch}`;
    if (reducing && !size.includes("X")) odd.push("REDUCING");
    if (equal && inches.length > 1 && size.includes("X")) odd.push("EQUAL");
  } else if (has(/\b(?:END\s*|WELD\s*)?CAPS?\b/)) kind = " CAP";
  else if (has(/\bREDUCERS?\b/)) kind = " REDUCER";
  else if (has(/\bELB?OWS?\b|\bEL+BOW?S?\b|\bELL\b|\bELBO?\b\.?/)) elbow = true;
  else if (/\bBEDN\b/.test(t)) return null;
  if (inches.length === 3 && kind !== " TEE") return null;
  // An elbow of two sizes is a reducing elbow, which no name here says.
  if (elbow && inches.length === 2) odd.push("REDUCING ELBOW");
  // The angle and the radius: 45 and 180 degrees and a short radius are other items; 90 and long are the plain elbow.
  if (!kind || / 180°/.test(kind)) {
    if (has(/\b45\s*(?:°|DEG(?:REE)?S?\b\.?|\*)?(?=\W)/)) kind = " 45°";
    else if (has(/\b180\s*(?:°|DEG(?:REE)?S?\b\.?)?(?=\W)/)) kind = " 180°";
    else has(/\b90\s*(?:°|DEG(?:REE)?S?\b\.?|D\b)?(?=\W)/);
    if (has(/\bS\.?R\.?(?![A-Z])|\bSHORT\s*RADIUS\b|\bR?\s*=?\s*1(?:\.0)?\s*D\b/)) kind += " 1D";
  } else if (/BEND/.test(kind)) has(/\b90\s*(?:°|DEG(?:REE)?S?\b\.?|D\b)?(?=\W)/);
  // Any other angle, a forged class (3000#): said once, as one word.
  t = t.replace(/(?<![\d.])(\d+(?:\.\d+)?)\s*(?:°|DEG(?:REE)?S?\b\.?)/g, (w: string, n: string) => (odd.push(`${n}°`), " ")).replace(/\b(?:CL(?:ASS)?\.?\s*)?(\d{3,5})\s*(?:#|LBS?\b)/g, (w: string, n: string) => (odd.push(`${n}#`), " "));
  t = t.replace(PLAIN, " ").replace(/^\W*(?:FOR|OF|AND|X|THE)\b/g, " ");

  // A length: 300MM, 300 MM LONG; the wall in mm said next to its schedule (SCH 40, 3.91 MM) is no news.
  let length = "";
  t = t.replace(/(?<![\d.])(\d+(?:\.\d+)?)\s*MM\b/g, (w: string, n: string) => {
    const chart = wall && !/MM$/.test(wall) ? chartWall(inches[0] ?? "", wall.slice(1)) : null;
    if (chart != null && Math.abs(chart - Number(n)) <= 0.15) return " ";
    if (Number(n) >= 65 && !length) {
      length = `${n}MM`;
      return " ";
    }
    odd.push(`${n}MM`);
    return " ";
  });
  // Seamless as the inventory writes it ("2"XSCH40（SMLS）"); semi- and not seamless are checked on their own (seamlessOf).
  const seamless = !/\b(?:SEMI|NOT|NON)\s*-?\s*(?:SMLS|SEAMLESS)/.test(t) && has(/\b(?:SMLS|SEAMLESS)\b/);
  // What is left: the inventory's own words stay in the name, the rest is the note.
  const words = tokens(t).filter((w) => !/^(?:DEG|DEGREE|°|THK|WALL|OF|AND|TYPE)$/.test(w));
  if (words.length > 14) return null;
  const own = words.filter((w) => vocabulary.has(w) && !HARMLESS.test(w) && !/^(?:STD|XS|XXS|WPL|WPC|WP|LR|EQUAL|CONC|ECC|CON|SMLS|SEAMLESS|CONCENTRIC|ECCENTRIC)$/.test(w));
  const rest = words.filter((w) => !own.includes(w));
  // "MAKE: TATA", "JINDAL MAKE": whose make it is doesn't change the item.
  const talk = tokens(t.replace(/([A-Z][\w&.-]*)\s+(?:MAKE|BRAND)\b(?!\s*[:=-])/g, (w: string, who: string) => (HARMLESS.test(who) ? w : " ")).replace(/\b(?:MAKE|BRAND)\s*[:=-]?\s*\S+/g, " ")).filter((w) => !own.includes(w));
  odd.push(...talk.filter((w) => !HARMLESS.test(w) && !/^(?:SMLS|SEAMLESS|°)$/.test(w)));
  const note = rest.join(" ");
  return {
    text: `${size}${wall}${kind}${seamless && vocabulary.has("SMLS") ? " SMLS" : ""}${own.length ? ` ${own.join(" ")}` : ""}`,
    note: seamless && !vocabulary.has("SMLS") ? ["SEAMLESS", note].filter(Boolean).join(" ") : note,
    ...(length ? { length } : {}),
    odd: [...new Set(odd)],
  };
}

/** The words of a line's leftover text that nobody here knows. */
export const oddWords = (text: string) => tokens(text.toUpperCase()).filter((w) => !HARMLESS.test(w) && !/^(?:SMLS|SEAMLESS|°|BW|LR|CS|MS|ELB?OWS?|ELL|TEES?|CAPS?|REDUCERS?|BENDS?|90|SCH\d*S?|STD|XX?S)$/.test(w));

/** Of a sentence's words (a letter, a message) only those that name another item count. */
export const barredWords = (words: string[]) => words.filter((w) => BARRED.test(w) || materialOf(w) != null || /^\d+(?:\.\d+)?MM$|^REDUC|^EQUAL$/.test(w));
