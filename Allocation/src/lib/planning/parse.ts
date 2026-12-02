// Excel upload parsing and validation. Sheets are recognised by their COLUMN HEADERS (not only by their
// names), because the same data is called different things in different workbooks.
import * as XLSX from "xlsx";
import type { PoKoRow, RateRow, RawOrderRow, ValidationIssue } from "./types.ts";
import { normKey } from "./derive.ts";
import { parseLooseDate } from "./dates.ts";

export type SheetKind = "orders" | "rates" | "progress" | "poko";

export interface RawRoll {
  rollId: string;
  knitOrder: string;
  mtrs: number;
  kg: number;
  machineNo: number | null;
  prodDate: string | null;
  poOverride: string;
}

export interface DetectedSheet {
  kind: SheetKind;
  sheetName: string;
  headerRow: number; // 1-based
  rowCount: number;
}

export interface ParsedWorkbook {
  fileName: string;
  sheets: DetectedSheet[];
  orders: RawOrderRow[];
  rates: RateRow[];
  poKo: PoKoRow[];
  rolls: RawRoll[];
  issues: ValidationIssue[];
}

const KIND_LABEL: Record<SheetKind, string> = {
  orders: "Production orders (PO Number, Description, Order Qty)",
  rates: "Production PDAY rates (GrgProduct, Mtr/Day)",
  progress: "Production progress (KnitOrder, Mtrs)",
  poko: "PO to Knit Order map (Legacy No., Production Ord.)"
};
export const kindLabel = (k: SheetKind) => KIND_LABEL[k];

const norm = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

function findCol(headers: string[], candidates: string[]): number {
  for (const c of candidates) {
    const i = headers.findIndex(h => h === c);
    if (i >= 0) return i;
  }
  for (const c of candidates) {
    const i = headers.findIndex(h => h.startsWith(c) || h.includes(c));
    if (i >= 0) return i;
  }
  return -1;
}

interface Layout {
  kind: SheetKind;
  headerRow: number;
  cols: Record<string, number>;
}

function detectLayout(rows: unknown[][]): Layout | null {
  const limit = Math.min(rows.length, 12);
  for (let r = 0; r < limit; r++) {
    const headers = (rows[r] ?? []).map(norm);
    if (headers.filter(h => h !== "").length < 2) continue;
    const po = findCol(headers, ["productionorder", "ponumber", "ponum", "productionord"]);
    const desc = findCol(headers, ["materialdescription", "description", "fabricdescription"]);
    const qty = findCol(headers, ["orderqty", "orderquantity", "quantity"]);
    if (po >= 0 && desc >= 0 && qty >= 0 && !headers.includes("knitorder")) {
      return { kind: "orders", headerRow: r, cols: { po, desc, qty, material: findCol(headers, ["materialcode", "material"]) } };
    }
    const grg = findCol(headers, ["grgproduct", "greigeid", "greigeproduct"]);
    const mtr = findCol(headers, ["mtrday", "mtrperday", "meterperday"]);
    if (grg >= 0 && mtr >= 0 && !headers.some(h => h === "mtrs")) return { kind: "rates", headerRow: r, cols: { grg, mtr } };
    const knit = findCol(headers, ["knitorder"]);
    const mtrs = findCol(headers, ["mtrs"]);
    if (knit >= 0 && mtrs >= 0) {
      return {
        kind: "progress", headerRow: r,
        cols: {
          knit, mtrs, kg: findCol(headers, ["kgs"]), roll: findCol(headers, ["rollid"]), machine: findCol(headers, ["knitmachine"]),
          date: findCol(headers, ["proddate", "transdate"]), po: findCol(headers, ["podonotchange", "po"])
        }
      };
    }
    const legacy = findCol(headers, ["legacyno"]);
    const prodOrd = findCol(headers, ["productionord"]);
    if (legacy >= 0 && prodOrd >= 0) return { kind: "poko", headerRow: r, cols: { legacy, po: prodOrd } };
  }
  return null;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
};

export async function parseWorkbookFile(file: File, knownMachineNos: number[]): Promise<ParsedWorkbook> {
  const issues: ValidationIssue[] = [];
  const out: ParsedWorkbook = { fileName: file.name, sheets: [], orders: [], rates: [], poKo: [], rolls: [], issues };
  let wb: XLSX.WorkBook;
  try {
    const buf = await file.arrayBuffer();
    wb = XLSX.read(buf, { type: "array", cellDates: false });
  } catch (e) {
    issues.push({ severity: "error", sheet: file.name, row: null, field: "file", message: `The file could not be read as an Excel workbook (${e instanceof Error ? e.message : String(e)}).` });
    return out;
  }

  const seen: Record<string, boolean> = {};
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
    const layout = detectLayout(rows);
    if (!layout) continue;
    if (seen[layout.kind]) {
      issues.push({ severity: "warning", sheet: name, row: null, field: "sheet", message: `Sheet "${name}" looks like a second ${kindLabel(layout.kind)} sheet and was ignored (the first one, "${out.sheets.find(s => s.kind === layout.kind)?.sheetName}", is used).` });
      continue;
    }
    seen[layout.kind] = true;
    const data = rows.slice(layout.headerRow + 1);
    out.sheets.push({ kind: layout.kind, sheetName: name, headerRow: layout.headerRow + 1, rowCount: data.length });
    const excelRow = (i: number) => layout.headerRow + 2 + i;

    if (layout.kind === "orders") {
      const c = layout.cols;
      data.forEach((row, i) => {
        const poRaw = row[c.po];
        const desc = String(row[c.desc] ?? "").trim();
        const qtyRaw = row[c.qty];
        if ((poRaw === null || poRaw === "") && desc === "" && (qtyRaw === null || qtyRaw === "")) return; // empty line
        const po = normKey(poRaw);
        const q = num(qtyRaw);
        if (po === "") issues.push({ severity: "error", sheet: name, row: excelRow(i), field: "PO Number", message: "PO number is missing." });
        if (desc === "") issues.push({ severity: "warning", sheet: name, row: excelRow(i), field: "Description", message: `PO ${po || "?"}: description is missing, so the gauge cannot be identified - this order will show as UNALLOCATED. You can still proceed.` });
        if (q === null) issues.push({ severity: "warning", sheet: name, row: excelRow(i), field: "Order Qty", message: `PO ${po || "?"}: order quantity is missing or not a number - this order will show as UNALLOCATED. You can still proceed.` });
        else if (q < 0) issues.push({ severity: "warning", sheet: name, row: excelRow(i), field: "Order Qty", message: `PO ${po}: order quantity is negative (${q}) - check the source file; the order will not be scheduled.` });
        else if (q === 0) issues.push({ severity: "warning", sheet: name, row: excelRow(i), field: "Order Qty", message: `PO ${po}: order quantity is zero.` });
        out.orders.push({ materialCode: c.material >= 0 ? String(row[c.material] ?? "").replace(/\u00a0/g, " ").trim() : "", poNumber: po, description: desc, qty: q });
      });
      const dup: Record<string, number> = {};
      out.orders.forEach(o => { if (o.poNumber !== "") dup[o.poNumber] = (dup[o.poNumber] ?? 0) + 1; });
      Object.keys(dup).forEach(k => {
        if (dup[k] > 1) issues.push({ severity: "error", sheet: name, row: null, field: "PO Number", message: `Duplicate PO number ${k} appears ${dup[k]} times.` });
      });
    }

    if (layout.kind === "rates") {
      const c = layout.cols;
      data.forEach((row, i) => {
        const g = String(row[c.grg] ?? "").trim();
        const m = num(row[c.mtr]);
        if (g === "" && m === null) return;
        if (g === "" || m === null) { issues.push({ severity: "error", sheet: name, row: excelRow(i), field: "GrgProduct / Mtr/Day", message: "Rate row is incomplete." }); return; }
        if (m <= 0) { issues.push({ severity: "error", sheet: name, row: excelRow(i), field: "Mtr/Day", message: `${g}: Mtr/Day must be greater than zero.` }); return; }
        out.rates.push({ greigeId: g, mtrPerDay: m });
      });
    }

    if (layout.kind === "poko") {
      const c = layout.cols;
      data.forEach(row => {
        const a = normKey(row[c.legacy]);
        const b = normKey(row[c.po]);
        if (a !== "" && b !== "") out.poKo.push({ legacyNo: a, poNumber: b });
      });
    }

    if (layout.kind === "progress") {
      const c = layout.cols;
      const machineSet = new Set(knownMachineNos);
      const badMachines: Record<string, number> = {};
      data.forEach((row, i) => {
        const knit = normKey(row[c.knit]);
        const m = num(row[c.mtrs]);
        if (knit === "" && m === null) return;
        if (m === null) { issues.push({ severity: "error", sheet: name, row: excelRow(i), field: "Mtrs", message: `Roll ${c.roll >= 0 ? normKey(row[c.roll]) : "?"}: Mtrs is missing or not a number.` }); return; }
        if (m < 0) { issues.push({ severity: "error", sheet: name, row: excelRow(i), field: "Mtrs", message: `Negative production quantity (${m}).` }); return; }
        const mach = c.machine >= 0 ? num(row[c.machine]) : null;
        if (mach !== null && !machineSet.has(mach)) badMachines[String(mach)] = (badMachines[String(mach)] ?? 0) + 1;
        out.rolls.push({
          rollId: c.roll >= 0 ? normKey(row[c.roll]) : "", knitOrder: knit, mtrs: m, kg: c.kg >= 0 ? num(row[c.kg]) ?? 0 : 0,
          machineNo: mach, prodDate: c.date >= 0 ? parseLooseDate(row[c.date]) : null, poOverride: c.po >= 0 ? normKey(row[c.po]) : ""
        });
      });
      Object.keys(badMachines).forEach(k => issues.push({ severity: "warning", sheet: name, row: null, field: "KnitMachine", message: `Machine number ${k} in ${badMachines[k]} production rolls is not in the machine master.` }));
      const ids: Record<string, number> = {};
      out.rolls.forEach(r => { if (r.rollId !== "") ids[r.rollId] = (ids[r.rollId] ?? 0) + 1; });
      const dupIds = Object.keys(ids).filter(k => ids[k] > 1);
      if (dupIds.length) issues.push({ severity: "warning", sheet: name, row: null, field: "RollID", message: `${dupIds.length} duplicate production roll record(s) found (first: ${dupIds.slice(0, 5).join(", ")}). They are counted like the Excel workbook counts them (SUMIF); remove duplicates in the source if they are not real.` });
    }
  }

  if (out.sheets.length === 0) {
    issues.push({
      severity: "error", sheet: file.name, row: null, field: "worksheets",
      message: `No supported worksheet was found. Sheets in this file: ${wb.SheetNames.join(", ") || "(none)"}. Expected one or more of: ${(["orders", "rates", "progress", "poko"] as SheetKind[]).map(kindLabel).join("; ")}.`
    });
  }
  return out;
}

/** Looks for orders/rates/progress/po-map problems that need data from more than one sheet. */
export function crossValidate(args: {
  orders: RawOrderRow[]; rates: RateRow[]; hasRatesSource: boolean; hasOrders: boolean;
}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (args.hasOrders && !args.hasRatesSource) {
    issues.push({ severity: "error", sheet: "Production PDAY", row: null, field: "rates", message: "No Production PDAY rate table is available. Upload it with the orders (or upload it once under Data Management) - machine hours cannot be calculated without it." });
  }
  return issues;
}

export function issuesToCsv(issues: ValidationIssue[]): string {
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = ["Severity,Sheet,Row,Field,Message"];
  issues.forEach(i => lines.push([i.severity, esc(i.sheet), i.row ?? "", esc(i.field), esc(i.message)].join(",")));
  return lines.join("\n");
}

// ------------------------------------------------------------------------------------------------
// Small single-purpose uploads: machine allocation, production quantity, PO -> KO.
// The right worksheet is found by its column headers (any sheet name, any column order).
// ------------------------------------------------------------------------------------------------

export interface SimpleParse<T> {
  fileName: string;
  sheetName: string;
  rows: T[];
  issues: ValidationIssue[];
  /** columns that were found (false when an optional column is missing) */
  hasDescription: boolean;
}

function exactCol(headers: string[], names: string[]): number {
  for (const n of names) { const i = headers.indexOf(n); if (i >= 0) return i; }
  return -1;
}

async function readFirstMatching(file: File, need: (headers: string[]) => boolean): Promise<{ rows: unknown[][]; headerRow: number; sheetName: string; headers: string[]; sheetNames: string[] } | null> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array", cellDates: false });
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
    for (let r = 0; r < Math.min(rows.length, 12); r++) {
      const headers = (rows[r] ?? []).map(norm);
      if (headers.filter(h => h !== "").length >= 2 && need(headers)) return { rows, headerRow: r, sheetName: name, headers, sheetNames: wb.SheetNames };
    }
  }
  return { rows: [], headerRow: -1, sheetName: "", headers: [], sheetNames: wb.SheetNames };
}

const PO_NAMES = ["po", "pono", "ponumber", "ponum", "productionorder", "productionord", "productionordernumber"];
const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v).replace(/\u00a0/g, " ").trim());

function failed<T>(file: File, expected: string, sheetNames: string[]): SimpleParse<T> {
  return { fileName: file.name, sheetName: "", rows: [], hasDescription: false, issues: [{ severity: "error", sheet: file.name, row: null, field: "columns", message: `No worksheet with the columns ${expected} was found. Sheets in this file: ${sheetNames.join(", ") || "(none)"}.` }] };
}

export interface AllocFileRow { rowNo: number; po: string; description: string; machine: string }
export async function parseAllocationFile(file: File): Promise<SimpleParse<AllocFileRow>> {
  let hit;
  try { hit = await readFirstMatching(file, h => exactCol(h, PO_NAMES) >= 0 && exactCol(h, ["machineno", "machine", "machinenumber", "machinenr", "mcno", "knitmachine"]) >= 0); }
  catch (e) { return { fileName: file.name, sheetName: "", rows: [], hasDescription: false, issues: [{ severity: "error", sheet: file.name, row: null, field: "file", message: `The file could not be read as an Excel workbook (${e instanceof Error ? e.message : String(e)}).` }] }; }
  if (!hit || hit.headerRow < 0) return failed(file, "PO and Machine No (and Material Description)", hit ? hit.sheetNames : []);
  const po = exactCol(hit.headers, PO_NAMES);
  const mc = exactCol(hit.headers, ["machineno", "machine", "machinenumber", "machinenr", "mcno", "knitmachine"]);
  const ds = exactCol(hit.headers, ["materialdescription", "description", "material", "fabricdescription"]);
  const issues: ValidationIssue[] = [];
  if (ds < 0) issues.push({ severity: "warning", sheet: hit.sheetName, row: null, field: "Material Description", message: "No Material Description column - orders can only be matched by PO number." });
  const rows: AllocFileRow[] = [];
  hit.rows.slice(hit.headerRow + 1).forEach((r, i) => {
    const p = normKey(r[po]);
    const m = r[mc];
    const d = ds >= 0 ? text(r[ds]) : "";
    if (p === "" && (m === null || m === "") && d === "") return;
    rows.push({ rowNo: hit.headerRow + 2 + i, po: p, description: d, machine: typeof m === "number" ? String(m) : text(m) });
  });
  if (rows.length === 0) issues.push({ severity: "error", sheet: hit.sheetName, row: null, field: "rows", message: "The sheet has no data rows." });
  return { fileName: file.name, sheetName: hit.sheetName, rows, issues, hasDescription: ds >= 0 };
}

export interface ProdFileRow { rowNo: number; po: string; qty: unknown }
export async function parseProductionQtyFile(file: File): Promise<SimpleParse<ProdFileRow>> {
  const QTY = ["productionqty", "producedqty", "productionquantity", "producedquantity", "production", "produced", "qty", "quantity", "mtrs", "mtr"];
  let hit;
  try { hit = await readFirstMatching(file, h => exactCol(h, PO_NAMES) >= 0 && exactCol(h, QTY) >= 0 && exactCol(h, ["knitorder"]) < 0); }
  catch (e) { return { fileName: file.name, sheetName: "", rows: [], hasDescription: false, issues: [{ severity: "error", sheet: file.name, row: null, field: "file", message: `The file could not be read as an Excel workbook (${e instanceof Error ? e.message : String(e)}).` }] }; }
  if (!hit || hit.headerRow < 0) return failed(file, "PO and Production Qty", hit ? hit.sheetNames : []);
  const po = exactCol(hit.headers, PO_NAMES);
  const q = exactCol(hit.headers, QTY);
  const rows: ProdFileRow[] = [];
  hit.rows.slice(hit.headerRow + 1).forEach((r, i) => {
    const p = normKey(r[po]);
    const v = r[q];
    if (p === "" && (v === null || v === "")) return;
    rows.push({ rowNo: hit.headerRow + 2 + i, po: p, qty: v });
  });
  const issues: ValidationIssue[] = rows.length === 0 ? [{ severity: "error", sheet: hit.sheetName, row: null, field: "rows", message: "The sheet has no data rows." }] : [];
  return { fileName: file.name, sheetName: hit.sheetName, rows, issues, hasDescription: false };
}

export interface KoFileRow { rowNo: number; ko: string; po: string }
export async function parsePoKoFile(file: File): Promise<SimpleParse<KoFileRow>> {
  const KO = ["legacyno", "legacynumber", "legacyorder", "ko", "kono", "konumber", "knitorder"];
  const PO = ["productionord", "productionorder", "po", "pono", "ponumber"];
  let hit;
  try { hit = await readFirstMatching(file, h => exactCol(h, KO) >= 0 && exactCol(h, PO) >= 0); }
  catch (e) { return { fileName: file.name, sheetName: "", rows: [], hasDescription: false, issues: [{ severity: "error", sheet: file.name, row: null, field: "file", message: `The file could not be read as an Excel workbook (${e instanceof Error ? e.message : String(e)}).` }] }; }
  if (!hit || hit.headerRow < 0) return failed(file, "Legacy No. and Production Ord.", hit ? hit.sheetNames : []);
  const ko = exactCol(hit.headers, KO);
  const po = exactCol(hit.headers, PO);
  const rows: KoFileRow[] = [];
  hit.rows.slice(hit.headerRow + 1).forEach((r, i) => {
    const k = normKey(r[ko]);
    const p = normKey(r[po]);
    if (k === "" && p === "") return;
    rows.push({ rowNo: hit.headerRow + 2 + i, ko: k, po: p });
  });
  const issues: ValidationIssue[] = rows.length === 0 ? [{ severity: "error", sheet: hit.sheetName, row: null, field: "rows", message: "The sheet has no data rows." }] : [];
  return { fileName: file.name, sheetName: hit.sheetName, rows, issues, hasDescription: false };
}
