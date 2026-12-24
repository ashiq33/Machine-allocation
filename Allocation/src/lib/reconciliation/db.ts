// Persistence for Yarn Stock & APM-SAP Reconciliation.
// Uses Supabase tables from migration 005_yarn_stock_reconciliation.sql with automatic localStorage fallback.
import { isSupabaseConfigured, supabase } from "../supabase.ts";
import { DEFAULT_MANUAL_LOT_MAP } from "./engine.ts";
import type { ApmStockRow, ManualLotMapRow, RefStockRow, SapStockRow } from "./engine.ts";

const LS_APM = "wk-recon:apm";
const LS_SAP = "wk-recon:sap";
const LS_REF = "wk-recon:ref";
const LS_MAP = "wk-recon:manual-map";
const LS_META = "wk-recon:meta";

export interface ReconData {
  apm: ApmStockRow[];
  sap: SapStockRow[];
  ref: RefStockRow[];
  manualMap: ManualLotMapRow[];
  lastUpdated: string | null;
  source: "supabase" | "local";
}

function lsGet<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function lsSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

export async function loadReconData(): Promise<ReconData> {
  if (!isSupabaseConfigured || !supabase) {
    return {
      apm: lsGet<ApmStockRow[]>(LS_APM, []),
      sap: lsGet<SapStockRow[]>(LS_SAP, []),
      ref: lsGet<RefStockRow[]>(LS_REF, []),
      manualMap: lsGet<ManualLotMapRow[]>(LS_MAP, DEFAULT_MANUAL_LOT_MAP),
      lastUpdated: lsGet<string | null>(LS_META, null),
      source: "local",
    };
  }

  try {
    const [apmRes, sapRes, refRes, mapRes] = await Promise.all([
      supabase.from("yarn_apm_stock").select("*").order("yarn_lot", { ascending: true }).limit(5000),
      supabase.from("yarn_sap_stock").select("*").order("batch", { ascending: true }).limit(5000),
      supabase.from("yarn_ref_stock").select("*").order("batch", { ascending: true }).limit(5000),
      supabase.from("yarn_manual_lot_map").select("*").order("apm_lot", { ascending: true }).limit(1000),
    ]);

    if (apmRes.error || sapRes.error || refRes.error || mapRes.error) {
      throw apmRes.error || sapRes.error || refRes.error || mapRes.error;
    }

    const apm: ApmStockRow[] = (apmRes.data ?? []).map((r: any) => ({
      yarnId: String(r.yarn_id ?? ""),
      yarnName: String(r.yarn_name ?? ""),
      count: String(r.count_text ?? ""),
      shade: String(r.shade ?? ""),
      shadeName: String(r.shade_name ?? ""),
      yarnLot: String(r.yarn_lot ?? ""),
      supplierLot: String(r.supplier_lot ?? ""),
      lotPrefix: String(r.lot_prefix ?? ""),
      suitability: String(r.suitability ?? ""),
      location: String(r.location ?? ""),
      wipStockKg: Number(r.wip_stock_kg ?? 0),
      storeStockKg: Number(r.store_stock_kg ?? 0),
      balAllocKg: Number(r.bal_alloc_kg ?? 0),
      totalStockKg: Number(r.total_stock_kg ?? 0),
      kgPerConeRaw: r.kg_per_cone === null || r.kg_per_cone === undefined ? null : Number(r.kg_per_cone),
      estNoEnds: Number(r.est_no_ends ?? 0),
      lotComments: String(r.lot_comments ?? ""),
      supplierId: String(r.supplier_id ?? ""),
      supplierName: String(r.supplier_name ?? ""),
      createdDate: String(r.created_date ?? ""),
      fabricCategory: String(r.fabric_category ?? ""),
      ageMnthCat: String(r.age_mnth_cat ?? ""),
      legacyCodeSap: String(r.legacy_code_sap ?? ""),
    }));

    const sap: SapStockRow[] = (sapRes.data ?? []).map((r: any) => ({
      materialCode: String(r.material_code ?? ""),
      materialDesc: String(r.material_desc ?? ""),
      plant: String(r.plant ?? ""),
      plantDesc: String(r.plant_desc ?? ""),
      storageLocation: String(r.storage_location ?? ""),
      slocDesc: String(r.sloc_desc ?? ""),
      batch: String(r.batch ?? ""),
      supplierLot: String(r.supplier_lot ?? ""),
      spec: String(r.spec ?? ""),
      maker: String(r.maker ?? ""),
      grade: String(r.grade ?? ""),
      unresStock: Number(r.unres_stock ?? 0),
      legacyNo: String(r.legacy_no ?? ""),
      warpLot: String(r.warp_lot ?? ""),
      grDate: String(r.gr_date ?? ""),
      netQty: Number(r.net_qty ?? 0),
      grossQty: Number(r.gross_qty ?? 0),
      unit: String(r.unit ?? "KG"),
    }));

    const ref: RefStockRow[] = (refRes.data ?? []).map((r: any) => ({
      materialCode: String(r.material_code ?? ""),
      yarnId: String(r.yarn_id ?? ""),
      materialDesc: String(r.material_desc ?? ""),
      batch: String(r.batch ?? ""),
      cones: Number(r.cones ?? 0),
      supplierLot: String(r.supplier_lot ?? ""),
      legacyNo: String(r.legacy_no ?? ""),
      grDate: String(r.gr_date ?? ""),
      sapStock: Number(r.sap_stock ?? 0),
      apmStock: Number(r.apm_stock ?? 0),
      diffQty: Number(r.diff_qty ?? 0),
    }));

    const manualMap: ManualLotMapRow[] =
      (mapRes.data ?? []).length > 0
        ? (mapRes.data ?? []).map((r: any) => ({
            apmLot: String(r.apm_lot ?? ""),
            sapBatch: String(r.sap_batch ?? ""),
            sapMaterialCode: String(r.sap_material_code ?? ""),
            note: String(r.note ?? ""),
          }))
        : DEFAULT_MANUAL_LOT_MAP;

    return { apm, sap, ref, manualMap, lastUpdated: new Date().toISOString(), source: "supabase" };
  } catch (err) {
    console.warn("Falling back to localStorage for yarn stock reconciliation:", err);
    return {
      apm: lsGet<ApmStockRow[]>(LS_APM, []),
      sap: lsGet<SapStockRow[]>(LS_SAP, []),
      ref: lsGet<RefStockRow[]>(LS_REF, []),
      manualMap: lsGet<ManualLotMapRow[]>(LS_MAP, DEFAULT_MANUAL_LOT_MAP),
      lastUpdated: lsGet<string | null>(LS_META, null),
      source: "local",
    };
  }
}

export async function saveReconSnapshot(
  kind: "apm" | "sap" | "ref" | "template",
  fileName: string,
  who: string,
  data: { apm?: ApmStockRow[]; sap?: SapStockRow[]; ref?: RefStockRow[]; manualMap?: ManualLotMapRow[] }
): Promise<"supabase" | "local"> {
  const now = new Date().toISOString();
  if (data.apm) lsSet(LS_APM, data.apm);
  if (data.sap) lsSet(LS_SAP, data.sap);
  if (data.ref) lsSet(LS_REF, data.ref);
  if (data.manualMap) lsSet(LS_MAP, data.manualMap);
  lsSet(LS_META, now);

  if (!isSupabaseConfigured || !supabase) return "local";

  try {
    const count = (data.apm?.length ?? 0) + (data.sap?.length ?? 0) + (data.ref?.length ?? 0);
    const { data: up, error: upErr } = await supabase
      .from("yarn_stock_uploads")
      .insert({ kind, file_name: fileName, rows_count: count, uploaded_by: who })
      .select("id")
      .single();
    if (upErr) throw upErr;
    const uploadId = up.id as string;

    if (data.apm) {
      await supabase.from("yarn_apm_stock").delete().neq("yarn_lot", "__never__");
      if (data.apm.length > 0) {
        const rows = data.apm.map(a => ({
          upload_id: uploadId,
          yarn_id: a.yarnId,
          yarn_name: a.yarnName,
          count_text: a.count,
          shade: a.shade,
          shade_name: a.shadeName,
          yarn_lot: a.yarnLot,
          supplier_lot: a.supplierLot,
          lot_prefix: a.lotPrefix,
          suitability: a.suitability,
          location: a.location,
          wip_stock_kg: a.wipStockKg,
          store_stock_kg: a.storeStockKg,
          bal_alloc_kg: a.balAllocKg,
          total_stock_kg: a.totalStockKg,
          kg_per_cone: a.kgPerConeRaw,
          est_no_ends: a.estNoEnds,
          lot_comments: a.lotComments,
          supplier_id: a.supplierId,
          supplier_name: a.supplierName,
          created_date: a.createdDate,
          fabric_category: a.fabricCategory,
          age_mnth_cat: a.ageMnthCat,
          legacy_code_sap: a.legacyCodeSap,
        }));
        const { error } = await supabase.from("yarn_apm_stock").insert(rows);
        if (error) throw error;
      }
    }

    if (data.sap) {
      await supabase.from("yarn_sap_stock").delete().neq("batch", "__never__");
      if (data.sap.length > 0) {
        const rows = data.sap.map(s => ({
          upload_id: uploadId,
          material_code: s.materialCode,
          material_desc: s.materialDesc,
          plant: s.plant,
          plant_desc: s.plantDesc,
          storage_location: s.storageLocation,
          sloc_desc: s.slocDesc,
          batch: s.batch,
          supplier_lot: s.supplierLot,
          spec: s.spec,
          maker: s.maker,
          grade: s.grade,
          unres_stock: s.unresStock,
          legacy_no: s.legacyNo,
          warp_lot: s.warpLot,
          gr_date: s.grDate,
          net_qty: s.netQty,
          gross_qty: s.grossQty,
          unit: s.unit,
        }));
        const { error } = await supabase.from("yarn_sap_stock").insert(rows);
        if (error) throw error;
      }
    }

    if (data.ref) {
      await supabase.from("yarn_ref_stock").delete().neq("batch", "__never__");
      if (data.ref.length > 0) {
        const rows = data.ref.map(r => ({
          upload_id: uploadId,
          material_code: r.materialCode,
          yarn_id: r.yarnId,
          material_desc: r.materialDesc,
          batch: r.batch,
          cones: r.cones,
          supplier_lot: r.supplierLot,
          legacy_no: r.legacyNo,
          gr_date: r.grDate,
          sap_stock: r.sapStock,
          apm_stock: r.apmStock,
          diff_qty: r.diffQty,
        }));
        const { error } = await supabase.from("yarn_ref_stock").insert(rows);
        if (error) throw error;
      }
    }

    if (data.manualMap && data.manualMap.length > 0) {
      const rows = data.manualMap.map(m => ({
        apm_lot: m.apmLot,
        sap_batch: m.sapBatch,
        sap_material_code: m.sapMaterialCode,
        note: m.note,
        updated_by: who,
        updated_at: now,
      }));
      const { error } = await supabase.from("yarn_manual_lot_map").upsert(rows, { onConflict: "apm_lot" });
      if (error) throw error;
    }

    return "supabase";
  } catch (err) {
    console.warn("Supabase save failed, kept in localStorage:", err);
    return "local";
  }
}

export async function upsertManualMapRow(row: ManualLotMapRow, who: string, current: ManualLotMapRow[]): Promise<ManualLotMapRow[]> {
  const next = current.filter(r => r.apmLot !== row.apmLot);
  next.push(row);
  next.sort((a, b) => a.apmLot.localeCompare(b.apmLot));
  lsSet(LS_MAP, next);
  if (isSupabaseConfigured && supabase) {
    await supabase.from("yarn_manual_lot_map").upsert(
      { apm_lot: row.apmLot, sap_batch: row.sapBatch, sap_material_code: row.sapMaterialCode, note: row.note, updated_by: who, updated_at: new Date().toISOString() },
      { onConflict: "apm_lot" }
    ).then(({ error }) => { if (error) console.warn("Manual map upsert warning:", error.message); });
  }
  return next;
}

export async function removeManualMapRow(apmLot: string, current: ManualLotMapRow[]): Promise<ManualLotMapRow[]> {
  const next = current.filter(r => r.apmLot !== apmLot);
  lsSet(LS_MAP, next);
  if (isSupabaseConfigured && supabase) {
    await supabase.from("yarn_manual_lot_map").delete().eq("apm_lot", apmLot)
      .then(({ error }) => { if (error) console.warn("Manual map delete warning:", error.message); });
  }
  return next;
}