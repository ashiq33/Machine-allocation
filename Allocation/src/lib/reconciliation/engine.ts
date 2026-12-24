// Pure APM-to-SAP Yarn Stock Reconciliation Engine, Excel Parser & Exporter.
// Mirrors APM_SAP_Auto_Reconciliation_Formula_Template_v6.xlsx (P0 -> P4 priority matching).
import * as XLSX from "xlsx";
import ExcelJS from "exceljs";

export interface ApmStockRow {
  yarnId: string;
  yarnName: string;
  count: string;
  shade: string;
  shadeName: string;
  yarnLot: string;
  supplierLot: string;
  lotPrefix: string; // Invoice number
  suitability: string;
  location: string;
  wipStockKg: number;
  storeStockKg: number;
  balAllocKg: number;
  totalStockKg: number;
  kgPerConeRaw: number | null;
  estNoEnds: number;
  lotComments: string;
  supplierId: string;
  supplierName: string;
  createdDate: string;
  fabricCategory: string;
  ageMnthCat: string;
  legacyCodeSap: string;
  raw?: Record<string, unknown>;
}

export interface SapStockRow {
  materialCode: string;
  materialDesc: string;
  plant: string;
  plantDesc: string;
  storageLocation: string;
  slocDesc: string;
  batch: string;
  supplierLot: string;
  spec: string;
  maker: string;
  grade: string;
  unresStock: number;
  legacyNo: string;
  warpLot: string;
  grDate: string;
  netQty: number;
  grossQty: number;
  unit: string;
  raw?: Record<string, unknown>;
}

export interface RefStockRow {
  materialCode: string;
  yarnId: string;
  materialDesc: string;
  batch: string;
  cones: number;
  supplierLot: string;
  legacyNo: string;
  grDate: string;
  sapStock: number;
  apmStock: number;
  diffQty: number;
}

export interface ManualLotMapRow {
  apmLot: string;
  sapBatch: string;
  sapMaterialCode: string;
  note: string;
}

export type MatchMethod =
  | "P0: Manual Lot Map"
  | "P1: Inv+YID+APM Qty"
  | "P2: Inv+YID+SAP Qty"
  | "P3: SAP Warp Lot"
  | "P4: Unique Inv+YID"
  | "MULTI-BATCH - VERIFY"
  | "UNMATCHED";

export type MatchStatus =
  | "MATCHED - OK"
  | "MATCHED - OK (WIP+YARN)"
  | "CHECK QTY DIFF"
  | "MULTI-BATCH - VERIFY"
  | "UNMATCHED - VERIFY";

export interface MatchedRow {
  sl: number;
  apmLot: string;
  invoice: string;
  yarnId: string;
  location: string;
  apmStockKg: number;
  estNoEnds: number;
  kgPerCone: number; // ROUND(apmStockKg / estNoEnds, 3)
  kgPerConeRaw: number | null; // APM native KgPerCone (e.g. 2.84 for label printing)
  sapBatch: string;
  sapMaterialCode: string;
  sapMaterialDesc: string;
  sapStockKg: number | null;
  batchTotalApmKg: number;
  diffKg: number | null;
  matchMethod: MatchMethod;
  status: MatchStatus;
  locationCount: number;
  // Label printing metadata
  yarnName: string;
  count: string;
  shade: string;
  shadeName: string;
  supplierLot: string;
  supplierName: string;
  suitability: string;
  fabricCategory: string;
  lotComments: string;
  createdDate: string;
  ageMnthCat: string;
}

export interface CombinedBatchRow {
  sapBatch: string;
  sapMaterialCode: string;
  invoices: string;
  apmLots: string[];
  combinedApmKg: number;
  sapStockKg: number;
  varianceKg: number;
  status: string;
  notes: string[];
}

export interface ReconciliationSummary {
  totalApmRows: number;
  uniqueApmLots: number;
  totalSapRows: number;
  totalRefRows: number;
  matchedP0P1P2: number;
  matchedP3P4: number;
  flaggedUnmatchedOrMulti: number;
  wipYarnSplitRows: number;
  qtyDiffOver1KgRows: number;
  matchRate: number; // 0..1
  totalApmKg: number;
  totalEstCones: number;
  weightedAvgKgPerCone: number;
  totalSapKg: number;
  netVarianceKg: number;
}

export interface ReconciliationResult {
  matched: MatchedRow[];
  unmatchedApm: MatchedRow[];
  unmatchedSap: SapStockRow[];
  combinedBatches: CombinedBatchRow[];
  summary: ReconciliationSummary;
}

export const DEFAULT_MANUAL_LOT_MAP: ManualLotMapRow[] = [
  { apmLot: "4297", sapBatch: "M501312140", sapMaterialCode: "YA0002506", note: "Combined lot with 5132 (YA24-587-1): 3,680.00 + 2,225.34 = 5,905.34 KG (SAP: 5,905.58 KG)" },
  { apmLot: "5132", sapBatch: "M501312140", sapMaterialCode: "YA0002506", note: "Combined lot with 4297 (YA24-587-1): 2,225.34 + 3,680.00 = 5,905.34 KG (SAP: 5,905.58 KG)" },
  { apmLot: "4298", sapBatch: "M501312141", sapMaterialCode: "YA0002506", note: "Combined lot with 5043 (YA24-587-1): 4,704.00 + 1,282.14 = 5,986.14 KG (SAP: 5,986.33 KG)" },
  { apmLot: "5043", sapBatch: "M501312141", sapMaterialCode: "YA0002506", note: "Combined lot with 4298 (YA24-587-1): 1,282.14 + 4,704.00 = 5,986.14 KG (SAP: 5,986.33 KG)" },
  { apmLot: "4104", sapBatch: "M501312164", sapMaterialCode: "YA0002494", note: "Combined lot with 5021 (YA24-142): 1,100.00 + 664.60 = 1,764.60 KG (SAP: 1,764.60 KG)" },
  { apmLot: "5021", sapBatch: "M501312164", sapMaterialCode: "YA0002494", note: "Combined lot with 4104 (YA24-142): 664.60 + 1,100.00 = 1,764.60 KG (SAP: 1,764.60 KG)" },
];

const cleanStr = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  return String(v).replace(/\u00a0/g, " ").trim();
};

export const normLot = (v: unknown): string => {
  const s = cleanStr(v);
  if (!s) return "";
  if (/^\d+\.0+$/.test(s)) return s.split(".")[0];
  return s;
};

const toNum = (v: unknown): number => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const s = cleanStr(v).replace(/,/g, "");
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const round3 = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;

const invYidKey = (inv: string, yid: string): string =>
  `${inv.trim().toUpperCase()}|${yid.trim()}`;

const invYidQtyKey = (inv: string, yid: string, qty: number): string =>
  `${invYidKey(inv, yid)}|${round2(qty).toFixed(2)}`;

const matBatchKey = (mat: string, batch: string): string =>
  `${mat.trim().toUpperCase()}|${batch.trim().toUpperCase()}`;

export function runReconciliation(
  apmRows: ApmStockRow[],
  sapRows: SapStockRow[],
  refRows: RefStockRow[],
  manualMap: ManualLotMapRow[]
): ReconciliationResult {
  // Index Manual Lot Map (P0)
  const manualByLot = new Map<string, ManualLotMapRow>();
  for (const m of manualMap) {
    const k = normLot(m.apmLot);
    if (k) manualByLot.set(k, { ...m, apmLot: k, sapBatch: cleanStr(m.sapBatch), sapMaterialCode: cleanStr(m.sapMaterialCode) });
  }

  // Index SAP by mat|batch and by clean warpLot
  const sapByMatBatch = new Map<string, SapStockRow>();
  const sapByWarpLot = new Map<string, SapStockRow>();
  for (const s of sapRows) {
    const b = cleanStr(s.batch);
    if (!b) continue;
    const mk = matBatchKey(s.materialCode, b);
    if (!sapByMatBatch.has(mk)) sapByMatBatch.set(mk, s);
    const wl = normLot(s.warpLot);
    if (wl && !sapByWarpLot.has(wl)) sapByWarpLot.set(wl, s);
  }

  // Index REF by P1 (inv|yid|apmQty), P2 (inv|yid|sapQty), P4 (inv|yid count & rows), mat|batch
  const refByApmQty = new Map<string, RefStockRow>();
  const refBySapQty = new Map<string, RefStockRow>();
  const refByInvYid = new Map<string, RefStockRow[]>();
  const refByMatBatch = new Map<string, RefStockRow>();
  for (const r of refRows) {
    if (!cleanStr(r.batch)) continue;
    const ik = invYidKey(r.legacyNo, r.yarnId);
    const list = refByInvYid.get(ik) ?? [];
    list.push(r);
    refByInvYid.set(ik, list);
    const ak = invYidQtyKey(r.legacyNo, r.yarnId, r.apmStock);
    if (!refByApmQty.has(ak)) refByApmQty.set(ak, r);
    const sk = invYidQtyKey(r.legacyNo, r.yarnId, r.sapStock);
    if (!refBySapQty.has(sk)) refBySapQty.set(sk, r);
    const mk = matBatchKey(r.materialCode, r.batch);
    if (!refByMatBatch.has(mk)) refByMatBatch.set(mk, r);
  }

  // Lot totals & location counts across all APM rows (handles WIP + YARN split lots)
  const lotTotalKg = new Map<string, number>();
  const lotLocSet = new Map<string, Set<string>>();
  for (const a of apmRows) {
    const lot = normLot(a.yarnLot);
    if (!lot) continue;
    lotTotalKg.set(lot, (lotTotalKg.get(lot) ?? 0) + a.totalStockKg);
    const locs = lotLocSet.get(lot) ?? new Set<string>();
    if (a.location) locs.add(a.location.trim().toUpperCase());
    lotLocSet.set(lot, locs);
  }

  // First pass: resolve batch, material code, match method
  const provisional = apmRows.map((a, idx) => {
    const lot = normLot(a.yarnLot);
    const totLotKg = lotTotalKg.get(lot) ?? a.totalStockKg;
    const ik = invYidKey(a.lotPrefix, a.yarnId);
    const qk = invYidQtyKey(a.lotPrefix, a.yarnId, totLotKg);

    let sapBatch = "UNMATCHED";
    let sapMaterialCode = "UNMATCHED";
    let matchMethod: MatchMethod = "UNMATCHED";

    const p0 = manualByLot.get(lot);
    const p1 = !p0 ? refByApmQty.get(qk) : undefined;
    const p2 = !p0 && !p1 ? refBySapQty.get(qk) : undefined;
    const p3 = !p0 && !p1 && !p2 ? sapByWarpLot.get(lot) : undefined;
    const p4List = !p0 && !p1 && !p2 && !p3 ? refByInvYid.get(ik) ?? [] : [];

    if (p0) {
      sapBatch = p0.sapBatch;
      sapMaterialCode = p0.sapMaterialCode;
      matchMethod = "P0: Manual Lot Map";
    } else if (p1) {
      sapBatch = cleanStr(p1.batch);
      sapMaterialCode = cleanStr(p1.materialCode);
      matchMethod = "P1: Inv+YID+APM Qty";
    } else if (p2) {
      sapBatch = cleanStr(p2.batch);
      sapMaterialCode = cleanStr(p2.materialCode);
      matchMethod = "P2: Inv+YID+SAP Qty";
    } else if (p3) {
      sapBatch = cleanStr(p3.batch);
      sapMaterialCode = cleanStr(p3.materialCode);
      matchMethod = "P3: SAP Warp Lot";
    } else if (p4List.length === 1) {
      sapBatch = cleanStr(p4List[0].batch);
      sapMaterialCode = cleanStr(p4List[0].materialCode);
      matchMethod = "P4: Unique Inv+YID";
    } else if (p4List.length > 1) {
      sapBatch = "MULTI-BATCH - VERIFY";
      sapMaterialCode = "MULTI-BATCH - VERIFY";
      matchMethod = "MULTI-BATCH - VERIFY";
    }

    return { a, sl: idx + 1, lot, sapBatch, sapMaterialCode, matchMethod };
  });

  // Sum all APM KG mapped to each SAP Batch + Material Code
  const batchTotalApm = new Map<string, number>();
  const matchedSapKeys = new Set<string>();
  for (const p of provisional) {
    if (p.sapBatch !== "UNMATCHED" && p.sapBatch !== "MULTI-BATCH - VERIFY") {
      const mk = matBatchKey(p.sapMaterialCode, p.sapBatch);
      batchTotalApm.set(mk, (batchTotalApm.get(mk) ?? 0) + p.a.totalStockKg);
      matchedSapKeys.add(mk);
    }
  }

  // Second pass: assemble final MatchedRow[]
  const matched: MatchedRow[] = provisional.map(p => {
    const isResolved = p.sapBatch !== "UNMATCHED" && p.sapBatch !== "MULTI-BATCH - VERIFY";
    const mk = isResolved ? matBatchKey(p.sapMaterialCode, p.sapBatch) : "";
    const sapHit = isResolved ? sapByMatBatch.get(mk) : undefined;
    const refHit = isResolved ? refByMatBatch.get(mk) : undefined;

    const sapMaterialDesc = !isResolved
      ? p.sapBatch
      : sapHit?.materialDesc || refHit?.materialDesc || "UNMATCHED";
    const sapStockKg = isResolved ? (sapHit ? sapHit.unresStock : 0) : null;
    const totalApmForBatch = isResolved ? round2(batchTotalApm.get(mk) ?? 0) : 0;
    const diffKg = isResolved && sapStockKg !== null ? round2(totalApmForBatch - sapStockKg) : null;
    const locCount = (lotLocSet.get(p.lot)?.size ?? 1);

    let status: MatchStatus;
    if (p.matchMethod === "UNMATCHED") {
      status = "UNMATCHED - VERIFY";
    } else if (p.matchMethod === "MULTI-BATCH - VERIFY") {
      status = "MULTI-BATCH - VERIFY";
    } else if (diffKg !== null && Math.abs(diffKg) > 1) {
      status = "CHECK QTY DIFF";
    } else if (locCount > 1) {
      status = "MATCHED - OK (WIP+YARN)";
    } else {
      status = "MATCHED - OK";
    }

    return {
      sl: p.sl,
      apmLot: p.lot,
      invoice: p.a.lotPrefix,
      yarnId: p.a.yarnId,
      location: p.a.location,
      apmStockKg: p.a.totalStockKg,
      estNoEnds: p.a.estNoEnds,
      kgPerCone: p.a.estNoEnds > 0 ? round3(p.a.totalStockKg / p.a.estNoEnds) : 0,
      kgPerConeRaw: p.a.kgPerConeRaw,
      sapBatch: p.sapBatch,
      sapMaterialCode: p.sapMaterialCode,
      sapMaterialDesc,
      sapStockKg,
      batchTotalApmKg: totalApmForBatch,
      diffKg,
      matchMethod: p.matchMethod,
      status,
      locationCount: locCount,
      yarnName: p.a.yarnName,
      count: p.a.count,
      shade: p.a.shade,
      shadeName: p.a.shadeName,
      supplierLot: p.a.supplierLot,
      supplierName: p.a.supplierName,
      suitability: p.a.suitability,
      fabricCategory: p.a.fabricCategory,
      lotComments: p.a.lotComments,
      createdDate: p.a.createdDate,
      ageMnthCat: p.a.ageMnthCat,
    };
  });

  const unmatchedApm = matched.filter(
    r => r.status === "UNMATCHED - VERIFY" || r.status === "MULTI-BATCH - VERIFY"
  );
  const unmatchedSap = sapRows.filter(
    s => cleanStr(s.batch) !== "" && !matchedSapKeys.has(matBatchKey(s.materialCode, s.batch))
  );

  // Combined lot-to-batch summary (any SAP batch mapped from 2+ manual lots OR 2+ unique APM lots)
  const byBatchLots = new Map<string, MatchedRow[]>();
  for (const r of matched) {
    if (r.matchMethod === "P0: Manual Lot Map") {
      const k = matBatchKey(r.sapMaterialCode, r.sapBatch);
      const list = byBatchLots.get(k) ?? [];
      list.push(r);
      byBatchLots.set(k, list);
    }
  }
  const combinedBatches: CombinedBatchRow[] = Array.from(byBatchLots.entries()).map(([k, rows]) => {
    const first = rows[0];
    const combinedApmKg = round2(rows.reduce((s, r) => s + r.apmStockKg, 0));
    const sapStockKg = first.sapStockKg ?? 0;
    const varianceKg = round2(combinedApmKg - sapStockKg);
    const notes = Array.from(
      new Set(rows.map(r => manualByLot.get(r.apmLot)?.note).filter((x): x is string => Boolean(x)))
    );
    const invoices = Array.from(new Set(rows.map(r => r.invoice).filter(Boolean))).join(", ");
    return {
      sapBatch: first.sapBatch,
      sapMaterialCode: first.sapMaterialCode,
      invoices,
      apmLots: Array.from(new Set(rows.map(r => r.apmLot))),
      combinedApmKg,
      sapStockKg,
      varianceKg,
      status: Math.abs(varianceKg) <= 1 ? "RECONCILED" : "CHECK QTY DIFF",
      notes,
    };
  }).sort((a, b) => a.sapBatch.localeCompare(b.sapBatch));

  const totalApmKg = round2(apmRows.reduce((s, r) => s + r.totalStockKg, 0));
  const totalEstCones = Math.round(apmRows.reduce((s, r) => s + r.estNoEnds, 0));
  const totalSapKg = round2(sapRows.reduce((s, r) => s + r.unresStock, 0));
  const matchedP0P1P2 = matched.filter(
    r =>
      r.matchMethod === "P0: Manual Lot Map" ||
      r.matchMethod === "P1: Inv+YID+APM Qty" ||
      r.matchMethod === "P2: Inv+YID+SAP Qty"
  ).length;
  const matchedP3P4 = matched.filter(
    r => r.matchMethod === "P3: SAP Warp Lot" || r.matchMethod === "P4: Unique Inv+YID"
  ).length;

  const summary: ReconciliationSummary = {
    totalApmRows: apmRows.length,
    uniqueApmLots: lotTotalKg.size,
    totalSapRows: sapRows.length,
    totalRefRows: refRows.length,
    matchedP0P1P2,
    matchedP3P4,
    flaggedUnmatchedOrMulti: unmatchedApm.length,
    wipYarnSplitRows: matched.filter(r => r.status === "MATCHED - OK (WIP+YARN)").length,
    qtyDiffOver1KgRows: matched.filter(r => r.status === "CHECK QTY DIFF").length,
    matchRate: apmRows.length > 0 ? (matchedP0P1P2 + matchedP3P4) / apmRows.length : 0,
    totalApmKg,
    totalEstCones,
    weightedAvgKgPerCone: totalEstCones > 0 ? round3(totalApmKg / totalEstCones) : 0,
    totalSapKg,
    netVarianceKg: round2(totalApmKg - totalSapKg),
  };

  return { matched, unmatchedApm, unmatchedSap, combinedBatches, summary };
}

// ============================================================================
// Excel / CSV Parser (accepts full v6 template OR individual APM/SAP/REF files)
// ============================================================================

const normHdr = (h: unknown): string => cleanStr(h).toLowerCase().replace(/[^a-z0-9]+/g, "");

function findCol(headers: string[], candidates: string[]): number {
  for (const c of candidates) {
    const idx = headers.indexOf(normHdr(c));
    if (idx >= 0) return idx;
  }
  return -1;
}

function sheetToApm(rows: unknown[][]): ApmStockRow[] {
  if (rows.length < 2) return [];
  const hdrs = (rows[0] ?? []).map(normHdr);
  const cLot = findCol(hdrs, ["yarnlot", "lot", "lotno"]);
  if (cLot < 0) return [];
  const get = (r: unknown[], names: string[]) => {
    const i = findCol(hdrs, names);
    return i >= 0 ? r[i] : "";
  };
  const out: ApmStockRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const lot = normLot(r[cLot]);
    if (!lot) continue;
    const rawKgCone = get(r, ["kgpercone"]);
    out.push({
      yarnId: normLot(get(r, ["yarnid"])),
      yarnName: cleanStr(get(r, ["yarnnamedescripion", "yarnnamedescription", "yarnname", "description"])),
      count: cleanStr(get(r, ["count"])),
      shade: cleanStr(get(r, ["shade"])),
      shadeName: cleanStr(get(r, ["shadename"])),
      yarnLot: lot,
      supplierLot: cleanStr(get(r, ["supplierlot"])),
      lotPrefix: cleanStr(get(r, ["lotprefix", "invoice", "invoiceno", "invoicenumber"])),
      suitability: cleanStr(get(r, ["lotsuitability", "suitability"])),
      location: cleanStr(get(r, ["location"])),
      wipStockKg: toNum(get(r, ["wipstockkg"])),
      storeStockKg: toNum(get(r, ["storestockkg"])),
      balAllocKg: toNum(get(r, ["balallockg"])),
      totalStockKg: toNum(get(r, ["totalstockkg", "stockkg"])),
      kgPerConeRaw: rawKgCone === "" || rawKgCone === null || rawKgCone === undefined ? null : toNum(rawKgCone),
      estNoEnds: toNum(get(r, ["estnoends", "cones"])),
      lotComments: cleanStr(get(r, ["lotcomments", "comments"])),
      supplierId: cleanStr(get(r, ["supplierid"])),
      supplierName: cleanStr(get(r, ["suppliername", "supplier"])),
      createdDate: cleanStr(get(r, ["createddate"])),
      fabricCategory: cleanStr(get(r, ["category", "fabriccategory"])),
      ageMnthCat: cleanStr(get(r, ["agemnthcat"])),
      legacyCodeSap: cleanStr(get(r, ["yrn010legacycodesap", "legacycodesap"])),
    });
  }
  return out;
}

function sheetToSap(rows: unknown[][]): SapStockRow[] {
  if (rows.length < 2) return [];
  const hdrs = (rows[0] ?? []).map(normHdr);
  const cBatch = findCol(hdrs, ["batch", "sapbatch", "batchno"]);
  if (cBatch < 0) return [];
  const get = (r: unknown[], names: string[]) => {
    const i = findCol(hdrs, names);
    return i >= 0 ? r[i] : "";
  };
  const out: SapStockRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const batch = cleanStr(r[cBatch]);
    if (!batch) continue;
    out.push({
      materialCode: cleanStr(get(r, ["materialcode", "material"])),
      materialDesc: cleanStr(get(r, ["materialdesc", "materialdescription"])),
      plant: cleanStr(get(r, ["plant"])),
      plantDesc: cleanStr(get(r, ["plantdesc"])),
      storageLocation: cleanStr(get(r, ["storagelocation", "sloc"])),
      slocDesc: cleanStr(get(r, ["slocdesc"])),
      batch,
      supplierLot: cleanStr(get(r, ["supplierlot"])),
      spec: cleanStr(get(r, ["spec"])),
      maker: cleanStr(get(r, ["maker"])),
      grade: cleanStr(get(r, ["grade"])),
      unresStock: toNum(get(r, ["unresstock", "unrestrictedstock"])),
      legacyNo: cleanStr(get(r, ["legacyno", "invoiceno"])),
      warpLot: normLot(get(r, ["warplot"])),
      grDate: cleanStr(get(r, ["productiongrdate", "grdate"])),
      netQty: toNum(get(r, ["netqty"])),
      grossQty: toNum(get(r, ["grossqty"])),
      unit: cleanStr(get(r, ["unit"])) || "KG",
    });
  }
  return out;
}

function sheetToRef(rows: unknown[][]): RefStockRow[] {
  if (rows.length < 2) return [];
  const hdrs = (rows[0] ?? []).map(normHdr);
  const cBatch = findCol(hdrs, ["batch", "sapbatch"]);
  if (cBatch < 0) return [];
  const get = (r: unknown[], names: string[]) => {
    const i = findCol(hdrs, names);
    return i >= 0 ? r[i] : "";
  };
  const out: RefStockRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const batch = cleanStr(r[cBatch]);
    if (!batch) continue;
    out.push({
      materialCode: cleanStr(get(r, ["materialcode"])),
      yarnId: normLot(get(r, ["yarnid"])),
      materialDesc: cleanStr(get(r, ["materialdesc"])),
      batch,
      cones: toNum(get(r, ["cones"])),
      supplierLot: cleanStr(get(r, ["supplierlot"])),
      legacyNo: cleanStr(get(r, ["legacyno"])),
      grDate: cleanStr(get(r, ["productiongrdate", "grdate"])),
      sapStock: toNum(get(r, ["sapstock"])),
      apmStock: toNum(get(r, ["apmstock"])),
      diffQty: toNum(get(r, ["differenceforinventory", "diff"])),
    });
  }
  return out;
}

function sheetToManualMap(rows: unknown[][]): ManualLotMapRow[] {
  const hdrIdx = rows.findIndex(r => findCol((r ?? []).map(normHdr), ["apmlotnumber", "apmlot"]) >= 0);
  if (hdrIdx < 0) return [];
  const hdrs = (rows[hdrIdx] ?? []).map(normHdr);
  const cLot = findCol(hdrs, ["apmlotnumber", "apmlot"]);
  const cBatch = findCol(hdrs, ["sapbatchnumber", "sapbatch"]);
  const cMat = findCol(hdrs, ["sapmaterialcode", "materialcode"]);
  const cNote = findCol(hdrs, ["notereason", "note", "reason"]);
  const out: ManualLotMapRow[] = [];
  for (let i = hdrIdx + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const apmLot = normLot(r[cLot]);
    const sapBatch = cleanStr(r[cBatch]);
    if (!apmLot || !sapBatch) continue;
    out.push({
      apmLot,
      sapBatch,
      sapMaterialCode: cMat >= 0 ? cleanStr(r[cMat]) : "",
      note: cNote >= 0 ? cleanStr(r[cNote]) : "",
    });
  }
  return out;
}

export interface ParsedStockFile {
  apm?: ApmStockRow[];
  sap?: SapStockRow[];
  ref?: RefStockRow[];
  manualMap?: ManualLotMapRow[];
  detected: string[];
}

export async function parseReconciliationFile(
  file: File,
  forceKind?: "apm" | "sap" | "ref"
): Promise<ParsedStockFile> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array", cellDates: false });
  const res: ParsedStockFile = { detected: [] };

  const readRows = (name: string) =>
    XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], {
      header: 1,
      raw: false,
      defval: "",
      blankrows: false,
    });

  if (forceKind) {
    const first = wb.SheetNames[0];
    if (!first) return res;
    const rows = readRows(first);
    if (forceKind === "apm") {
      res.apm = sheetToApm(rows);
      res.detected.push(`APM (${res.apm.length} rows)`);
    } else if (forceKind === "sap") {
      res.sap = sheetToSap(rows);
      res.detected.push(`SAP (${res.sap.length} rows)`);
    } else {
      res.ref = sheetToRef(rows);
      res.detected.push(`REF (${res.ref.length} rows)`);
    }
    return res;
  }

  for (const name of wb.SheetNames) {
    const up = name.toUpperCase().trim();
    const rows = readRows(name);
    if (up === "INPUT_APM") {
      res.apm = sheetToApm(rows);
      res.detected.push(`INPUT_APM (${res.apm.length} rows)`);
    } else if (up === "INPUT_SAP") {
      res.sap = sheetToSap(rows);
      res.detected.push(`INPUT_SAP (${res.sap.length} rows)`);
    } else if (up === "INPUT_REF") {
      res.ref = sheetToRef(rows);
      res.detected.push(`INPUT_REF (${res.ref.length} rows)`);
    } else if (up === "MANUAL_LOT_MAP") {
      res.manualMap = sheetToManualMap(rows);
      res.detected.push(`MANUAL_LOT_MAP (${res.manualMap.length} rows)`);
    }
  }

  // Fallback: auto-detect single-sheet file by headers
  if (!res.apm && !res.sap && !res.ref && wb.SheetNames[0]) {
    const rows = readRows(wb.SheetNames[0]);
    const hdrs = (rows[0] ?? []).map(normHdr);
    if (hdrs.includes("yarnlot") || hdrs.includes("totalstockkg")) {
      res.apm = sheetToApm(rows);
      res.detected.push(`APM (${res.apm.length} rows)`);
    } else if (hdrs.includes("unresstock") || hdrs.includes("storagelocation")) {
      res.sap = sheetToSap(rows);
      res.detected.push(`SAP (${res.sap.length} rows)`);
    } else if (hdrs.includes("apmstock") && hdrs.includes("sapstock")) {
      res.ref = sheetToRef(rows);
      res.detected.push(`REF (${res.ref.length} rows)`);
    }
  }
  return res;
}

// ============================================================================
// Corporate Beige Excel Export (with live formulas)
// ============================================================================
export async function exportReconciliationExcel(result: ReconciliationResult): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const darkBrown = "FF40372F";
  const taupe = "FFA9957B";
  const zebra = "FFF7F4EE";
  const textDark = "FF333333";

  const addSheetHeader = (ws: ExcelJS.Worksheet, title: string, cols: number) => {
    ws.mergeCells(1, 1, 1, cols);
    const t = ws.getCell(1, 1);
    t.value = title;
    t.font = { bold: true, size: 13, color: { argb: "FFFFFFFF" }, name: "Calibri" };
    t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: darkBrown } };
    t.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(1).height = 28;
  };

  // Summary Sheet
  const wsSum = wb.addWorksheet("Summary");
  addSheetHeader(wsSum, "KPP — APM vs SAP Yarn Stock Reconciliation Summary", 3);
  wsSum.addRow(["Metric", "Value", "Unit"]).eachCell(c => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: taupe } };
  });
  const s = result.summary;
  const kpis: Array<[string, number, string, string]> = [
    ["Total APM Rows", s.totalApmRows, "Rows", "#,##0"],
    ["Unique APM Lots", s.uniqueApmLots, "Lots", "#,##0"],
    ["Total SAP Active Rows", s.totalSapRows, "Rows", "#,##0"],
    ["Matched (P0-P2)", s.matchedP0P1P2, "Rows", "#,##0"],
    ["Matched (P3-P4)", s.matchedP3P4, "Rows", "#,##0"],
    ["Flagged (Unmatched / Multi-Batch)", s.flaggedUnmatchedOrMulti, "Rows", "#,##0"],
    ["WIP+YARN Split Rows", s.wipYarnSplitRows, "Rows", "#,##0"],
    ["Qty Diff > 1 KG Rows", s.qtyDiffOver1KgRows, "Rows", "#,##0"],
    ["Total APM Stock", s.totalApmKg, "KG", "#,##0.00"],
    ["Total Estimated Cones", s.totalEstCones, "Cones", "#,##0"],
    ["Weighted Avg KG/Cone", s.weightedAvgKgPerCone, "KG/Cone", "0.000"],
    ["Total SAP Stock", s.totalSapKg, "KG", "#,##0.00"],
    ["Net Variance (APM - SAP)", s.netVarianceKg, "KG", "#,##0.00"],
  ];
  kpis.forEach(([label, val, unit, fmt], idx) => {
    const r = wsSum.addRow([label, val, unit]);
    r.getCell(2).numFmt = fmt;
    if (idx % 2 === 1) r.eachCell(c => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } }; });
    r.eachCell(c => { c.font = { color: { argb: textDark } }; });
  });
  wsSum.columns = [{ width: 34 }, { width: 18 }, { width: 12 }];

  // Matching Master Sheet
  const wsM = wb.addWorksheet("Lot-Wise Report");
  addSheetHeader(wsM, "KPP — Printable APM Lot-Wise Stock & SAP Batch Mapping Report", 14);
  const hdr = wsM.addRow([
    "SL", "APM Lot", "Invoice", "SAP Batch", "SAP Material", "Description",
    "Yarn ID", "Location", "APM Stock (KG)", "Est Cones", "KG/Cone",
    "SAP Stock (KG)", "Diff (KG)", "Status"
  ]);
  hdr.eachCell(c => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: taupe } };
  });
  result.matched.forEach((m, i) => {
    const rowIdx = i + 3;
    const row = wsM.addRow([
      m.sl, m.apmLot, m.invoice, m.sapBatch, m.sapMaterialCode, m.sapMaterialDesc,
      m.yarnId, m.location, m.apmStockKg, m.estNoEnds,
      { formula: `IF(J${rowIdx}>0,ROUND(I${rowIdx}/J${rowIdx},3),0)` },
      m.sapStockKg ?? "", m.diffKg ?? "", m.status
    ]);
    row.getCell(9).numFmt = "#,##0.00";
    row.getCell(10).numFmt = "#,##0";
    row.getCell(11).numFmt = "0.000";
    row.getCell(12).numFmt = "#,##0.00";
    row.getCell(13).numFmt = "#,##0.00";
    if (i % 2 === 1) row.eachCell(c => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } }; });
  });
  const lastRow = result.matched.length + 2;
  const totRow = wsM.addRow([
    "", "TOTAL", "", "", "", "", "", "",
    { formula: `SUM(I3:I${lastRow})` },
    { formula: `SUM(J3:J${lastRow})` },
    { formula: `IF(J${lastRow + 1}>0,ROUND(I${lastRow + 1}/J${lastRow + 1},3),0)` },
    "", "", ""
  ]);
  totRow.font = { bold: true };
  totRow.getCell(9).numFmt = "#,##0.00";
  totRow.getCell(10).numFmt = "#,##0";
  totRow.getCell(11).numFmt = "0.000";
  wsM.columns = [
    { width: 6 }, { width: 10 }, { width: 14 }, { width: 14 }, { width: 13 }, { width: 28 },
    { width: 9 }, { width: 9 }, { width: 15 }, { width: 11 }, { width: 10 },
    { width: 15 }, { width: 12 }, { width: 22 }
  ];

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `APM_SAP_Reconciliation_${new Date().toISOString().slice(0, 10)}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}