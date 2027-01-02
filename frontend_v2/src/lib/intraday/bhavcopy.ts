// -----------------------------------------------------------------------------
// Intraday tools — reading NSE's daily files, in the browser.
//
//   parseBhavcopy   "Full bhavcopy and security deliverable data"
//                   (sec_bhavdata_full_DDMMYYYY.csv): one row per security.
//   parseFnoList    "F&O market lots" (fo_mktlots.csv): the stocks with
//                   derivatives, their lot size, and which are being dropped.
//
// Both refuse a file they do not recognise instead of guessing. Nothing is
// uploaded anywhere: the text is read and parsed on this device.
// -----------------------------------------------------------------------------

export interface BhavRow {
  sym: string;
  series: string;
  /** NSE's previous close for the session. */
  pc: number;
  o: number;
  h: number;
  l: number;
  last: number;
  c: number;
  vol: number;
  /** Turnover in lakh rupees. */
  turnover: number;
}

export interface BhavFile {
  /** ISO date of the session. */
  date: string;
  rows: BhavRow[];
  /** Rows dropped because a price was missing or impossible. */
  skipped: number;
}

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** "01-Jan-2027" -> "2027-01-01". */
export function parseNseDate(s: string): string | null {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const mm = MONTHS[m[2]!.toLowerCase()];
  return mm ? `${m[3]}-${mm}-${m[1]!.padStart(2, "0")}` : null;
}

function cells(line: string): string[] {
  return line.split(",").map((c) => c.trim());
}

const NEED = ["SYMBOL", "SERIES", "DATE1", "PREV_CLOSE", "OPEN_PRICE", "HIGH_PRICE", "LOW_PRICE",
              "LAST_PRICE", "CLOSE_PRICE", "TTL_TRD_QNTY", "TURNOVER_LACS"] as const;

export function parseBhavcopy(text: string): BhavFile {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  const head = cells(lines[0] ?? "").map((h) => h.toUpperCase());
  const col = Object.fromEntries(NEED.map((n) => [n, head.indexOf(n)])) as Record<(typeof NEED)[number], number>;
  const missing = NEED.filter((n) => col[n] < 0);
  if (missing.length) {
    throw new Error(
      `This does not look like NSE's full bhavcopy (sec_bhavdata_full_DDMMYYYY.csv). Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`);
  }
  const rows: BhavRow[] = [];
  const dates = new Set<string>();
  let skipped = 0;
  for (const line of lines.slice(1)) {
    const c = cells(line);
    const num = (k: (typeof NEED)[number]) => Number(c[col[k]]);
    const date = parseNseDate(c[col.DATE1] ?? "");
    const row: BhavRow = {
      sym: (c[col.SYMBOL] ?? "").toUpperCase(), series: (c[col.SERIES] ?? "").toUpperCase(),
      pc: num("PREV_CLOSE"), o: num("OPEN_PRICE"), h: num("HIGH_PRICE"), l: num("LOW_PRICE"),
      last: num("LAST_PRICE"), c: num("CLOSE_PRICE"), vol: num("TTL_TRD_QNTY"), turnover: num("TURNOVER_LACS"),
    };
    const sane = row.sym !== "" && date != null &&
      [row.o, row.h, row.l, row.c].every((x) => Number.isFinite(x) && x > 0) &&
      row.h >= row.l && row.h >= row.o && row.l <= row.o && row.c <= row.h + 1e-6 && row.c >= row.l - 1e-6;
    if (!sane) { skipped += 1; continue; }
    dates.add(date!);
    rows.push(row);
  }
  if (rows.length === 0) throw new Error("The file has the right columns but no usable rows.");
  if (dates.size !== 1) {
    throw new Error(`The file holds ${dates.size} different dates. A daily bhavcopy has one.`);
  }
  return { date: [...dates][0]!, rows, skipped };
}

export interface FnoStock { lot: number; leaving: boolean }

export interface FnoList {
  /** Contract months the file lists for stocks, e.g. ["JAN-27", "FEB-27", "MAR-27"]. */
  months: string[];
  stocks: Record<string, FnoStock>;
}

export function parseFnoList(text: string): FnoList {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map(cells);
  const at = lines.findIndex((c) => /^derivatives on individual securities/i.test(c[0] ?? ""));
  if (at < 0) {
    throw new Error("This does not look like NSE's F&O lot-size file (fo_mktlots.csv): the \"Derivatives on Individual Securities\" row is missing.");
  }
  const months = (lines[at] ?? []).slice(2).filter((m) => m !== "");
  const stocks: Record<string, FnoStock> = {};
  for (const c of lines.slice(at + 1)) {
    const sym = (c[1] ?? "").toUpperCase();
    if (!sym || sym === "SYMBOL") continue;
    const lots = c.slice(2, 2 + months.length);
    const lot = Number(lots.find((x) => x !== "") ?? NaN);
    if (!Number.isFinite(lot) || lot <= 0) continue;
    stocks[sym] = { lot, leaving: lots.some((x) => x === "") };
  }
  const n = Object.keys(stocks).length;
  if (n < 50) throw new Error(`Only ${n} stocks were found in the F&O file. It looks incomplete.`);
  return { months, stocks };
}
