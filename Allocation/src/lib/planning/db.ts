// Persistence for the planning module. With Supabase configured everything is stored in PostgreSQL (tables in
// supabase/schema.sql, written through the transactional function save_plan_state). Without Supabase credentials the
// same API falls back to this browser's localStorage so the app can still be previewed locally.
import { isSupabaseConfigured, supabase } from "../supabase.ts";
import type { MachineDef, PoKoRow, RateRow, RawOrderRow } from "./types.ts";
import type { Computed, Downtime, HistoryEntry, ManualConfirmation, PlanDoc, PlanOrder, PlanStatus, ProductionRecord, UploadBatch, UploadMeta } from "./plan.ts";
import { DEFAULT_MACHINES, defaultParams, newId, nextVersion } from "./plan.ts";
import { barOf, gaugeOf } from "./derive.ts";
import type { RawRoll } from "./parse.ts";

export type UploadKind = "orders" | "rates" | "poko" | "progress";
export interface NewUpload { kind: UploadKind; fileName: string; rows: number; payload: unknown; clientId: string }

export interface PlanSummaryRow {
  id: string;
  planMonth: string;
  title: string;
  status: PlanStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  createdBy: string;
  summary: Record<string, number>;
}

export interface Snapshot { id: string; label: string; savedAt: string; savedBy: string; data: { rows: SnapshotRow[] } }
export interface SnapshotRow { po: string; machine: number | null; state: string; start: string | null; end: string | null; remaining: number; auto: number | null }

import type { UserPermissions } from "../permissions";
export interface ProfileRow { id: string; email: string | null; full_name: string; role: "admin" | "boss" | "user"; permissions?: UserPermissions | null }

const LS_PLANS = "wk-planning-plans-v1";
const LS_HISTORY = "wk-planning-history-v1";
const LS_SNAPS = "wk-planning-snapshots-v1";
const LS_MACHINES = "wk-planning-machines-v1";
const LS_DOWNTIME = "wk-planning-downtime-v1";
const LS_UPLOADS = "wk-planning-uploads-v1";
const LS_POKO = "wk-planning-poko-v1";
const LS_BATCHES = "wk-planning-batches-v1";
const LS_SETTINGS = "wk-planning-settings-v1";

function lsGet<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}
function lsSet(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { throw new Error("This browser's storage is full. Configure Supabase to store plans in the database."); }
}

async function currentUserId(): Promise<string> {
  if (!supabase) return "local";
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error("Your login session is missing or expired. Sign in again.");
  return data.user.id;
}

// ---- machine master ------------------------------------------------------------------------

function machineFromRow(r: any): MachineDef {
  return {
    machineNo: Number(r.machine_no), group: String(r.bar_gauge), gauge: String(r.gauge), bar: String(r.bars ?? ""),
    availDays: r.avail_days === null || r.avail_days === undefined ? null : Number(r.avail_days),
    efficiency: r.efficiency === null || r.efficiency === undefined ? null : Number(r.efficiency), active: Boolean(r.active), sortOrder: Number(r.sort_order),
    workingHours: Number(r.working_hours) === 24 ? 24 : Number(r.working_hours) === 16 ? 16 : null
  };
}

/** PostgREST returns at most 1000 rows per request: read big tables page by page so nothing is silently cut off. */
async function fetchAll(make: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make(from, from + 999);
    if (error) throw error;
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < 1000) break;
    if (from > 200000) break;
  }
  return out;
}

export async function loadMachineMaster(): Promise<MachineDef[]> {
  if (!isSupabaseConfigured || !supabase) return lsGet<MachineDef[]>(LS_MACHINES, DEFAULT_MACHINES).map(m => ({ ...m, workingHours: m.workingHours === 16 || m.workingHours === 24 ? m.workingHours : null }));
  const { data, error } = await supabase.from("machine_master").select("*").order("sort_order", { ascending: true });
  if (error) throw error;
  const rows = (data ?? []).map(machineFromRow);
  return rows.length ? rows : DEFAULT_MACHINES;
}

export async function saveMachineMaster(list: MachineDef[]): Promise<void> {
  const clean = list.map(m => ({ ...m, gauge: gaugeOf(m.group), bar: barOf(m.group), workingHours: m.workingHours === 16 || m.workingHours === 24 ? m.workingHours : null }));
  if (!isSupabaseConfigured || !supabase) { lsSet(LS_MACHINES, clean); return; }
  const rows = clean.map(m => ({
    machine_no: m.machineNo, bar_gauge: m.group, gauge: m.gauge, bars: m.bar, avail_days: m.availDays, efficiency: m.efficiency, active: m.active,
    sort_order: m.sortOrder, working_hours: m.workingHours, updated_at: new Date().toISOString()
  }));
  const { error } = await supabase.from("machine_master").upsert(rows, { onConflict: "machine_no" });
  if (error) throw error;
}

// ---- downtime ------------------------------------------------------------------------------

export async function loadDowntime(): Promise<Downtime[]> {
  if (!isSupabaseConfigured || !supabase) return lsGet<Downtime[]>(LS_DOWNTIME, []);
  const { data, error } = await supabase.from("machine_downtime").select("*").order("start_date", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ id: String(r.id), machineNo: Number(r.machine_no), start: String(r.start_date), end: String(r.end_date), reason: String(r.reason ?? "") }));
}

export async function addDowntime(d: Omit<Downtime, "id">): Promise<void> {
  if (!isSupabaseConfigured || !supabase) { lsSet(LS_DOWNTIME, [...lsGet<Downtime[]>(LS_DOWNTIME, []), { ...d, id: newId() }]); return; }
  const { error } = await supabase.from("machine_downtime").insert({ machine_no: d.machineNo, start_date: d.start, end_date: d.end, reason: d.reason });
  if (error) throw error;
}

export async function removeDowntime(id: string): Promise<void> {
  if (!isSupabaseConfigured || !supabase) { lsSet(LS_DOWNTIME, lsGet<Downtime[]>(LS_DOWNTIME, []).filter(d => d.id !== id)); return; }
  const { error } = await supabase.from("machine_downtime").delete().eq("id", id);
  if (error) throw error;
}

// ---- plans ---------------------------------------------------------------------------------

export async function listPlans(): Promise<PlanSummaryRow[]> {
  if (!isSupabaseConfigured || !supabase) {
    const plans = lsGet<Record<string, PlanDoc>>(LS_PLANS, {});
    return Object.values(plans).map(p => ({
      id: p.id, planMonth: p.planMonth, title: p.title, status: p.status, version: p.version, createdAt: p.createdAt, updatedAt: p.updatedAt,
      confirmedAt: p.status === "confirmed" ? p.updatedAt : null, createdBy: p.createdBy, summary: (p as unknown as { summary?: Record<string, number> }).summary ?? {}
    })).sort((a, b) => (a.planMonth === b.planMonth ? b.version - a.version : a.planMonth < b.planMonth ? 1 : -1));
  }
  const { data, error } = await supabase.from("monthly_plans").select("id,plan_month,title,status,version,created_at,updated_at,confirmed_at,created_by,summary")
    .order("plan_month", { ascending: false }).order("version", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: String(r.id), planMonth: String(r.plan_month), title: String(r.title ?? ""), status: r.status as PlanStatus, version: Number(r.version), createdAt: String(r.created_at),
    updatedAt: String(r.updated_at), confirmedAt: r.confirmed_at ? String(r.confirmed_at) : null, createdBy: String(r.created_by ?? ""), summary: (r.summary ?? {}) as Record<string, number>
  }));
}

export async function loadPlan(id: string, machinesFallback: MachineDef[]): Promise<PlanDoc> {
  if (!isSupabaseConfigured || !supabase) {
    const plans = lsGet<Record<string, PlanDoc>>(LS_PLANS, {});
    const p = plans[id];
    if (!p) throw new Error("Plan not found in this browser.");
    p.pendingHistory = [];
    p.downtime = lsGet<Downtime[]>(LS_DOWNTIME, []);
    p.manualConfirmations = p.manualConfirmations ?? [];
    p.productionRecords = p.productionRecords ?? [];
    p.batches = p.batches ?? [];
    p.pendingBatchIds = []; p.pendingRecordIds = [];
    p.machines = p.machines.map(m => ({ ...m, workingHours: m.workingHours ?? null }));
    p.params = { ...defaultParams(p.planMonth), ...p.params };
    const map = lsGet<Array<{ poNumber: string; legacyNo: string }>>(LS_POKO, []);
    if (map.length) p.poKo = map;
    return p;
  }
  const { data: plan, error } = await supabase.from("monthly_plans").select("*").eq("id", id).single();
  if (error) throw error;
  const ords = await fetchAll((f, t) => supabase!.from("production_orders").select("*").eq("plan_id", id).order("line_no", { ascending: true }).range(f, t));
  const { data: ups, error: e3 } = await supabase.from("production_uploads").select("id,kind,file_name,row_count,uploaded_at").eq("plan_id", id).order("uploaded_at", { ascending: false });
  if (e3) throw e3;
  const mans = await fetchAll((f, t) => supabase!.from("manual_confirmations").select("*").eq("plan_id", id).order("created_at", { ascending: true }).range(f, t));
  const recs = await fetchAll((f, t) => supabase!.from("production_quantity_records").select("*").eq("plan_id", id).order("created_at", { ascending: true }).order("id", { ascending: true }).range(f, t));
  const { data: bats, error: e5 } = await supabase.from("upload_batches").select("*").eq("plan_id", id).order("created_at", { ascending: true });
  if (e5) throw e5;
  const latest = async (kind: UploadKind): Promise<any[]> => {
    const { data: d, error: e } = await supabase!.from("production_uploads").select("payload").eq("plan_id", id).eq("kind", kind).order("uploaded_at", { ascending: false }).limit(1);
    if (e) throw e;
    const rows = d && d[0] ? (d[0] as any).payload?.rows : [];
    return Array.isArray(rows) ? rows : [];
  };
  const [rates, pokoLegacy, progress] = await Promise.all([latest("rates"), latest("poko"), latest("progress")]);
  const poMap = await loadPoKoMap();
  const poko = poMap.length ? poMap : pokoLegacy; // the global PO->KO table; plans created before it existed fall back to their own uploaded sheet
  const downtime = await loadDowntime();
  const machines = (Array.isArray(plan.machines) && plan.machines.length ? (plan.machines as MachineDef[]) : machinesFallback).map(m => ({ ...m, workingHours: m.workingHours === 16 || m.workingHours === 24 ? m.workingHours : null }));
  const orders: PlanOrder[] = (ords ?? []).map((o: any) => ({
    id: String(o.id), source: o.source === "manual" ? "manual" : "upload",
    line: Number(o.line_no), poNumber: String(o.po_number), materialCode: String(o.material_code ?? ""), description: String(o.description ?? ""),
    qty: o.order_qty === null ? null : Number(o.order_qty), priority: o.priority === null ? null : Number(o.priority), dueDate: o.due_date ? String(o.due_date) : null,
    lockedMachine: o.locked_machine_no === null ? null : Number(o.locked_machine_no), sortKeyOverride: o.sort_key_override === null ? null : Number(o.sort_key_override),
    schedStart: o.sched_start ? String(o.sched_start) : null, schedEnd: o.sched_end ? String(o.sched_end) : null
  }));
  const manualConfirmations: ManualConfirmation[] = (mans ?? []).map((m: any) => ({
    id: String(m.id), poNumber: String(m.po_number), qty: Number(m.qty), prodDate: m.prod_date ? String(m.prod_date) : null,
    machineNo: m.machine_no === null ? null : Number(m.machine_no), note: String(m.note ?? ""), createdBy: String(m.created_by ?? ""), createdAt: String(m.created_at)
  }));
  const settings = (plan.settings ?? {}) as { lockProducedToActualMachine?: boolean };
  return {
    productionRecords: (recs ?? []).map((r: any): ProductionRecord => ({
      id: String(r.id), batchId: String(r.batch_id), poNumber: String(r.po_number), mode: r.mode === "daily" ? "daily" : "cumulative", qty: Number(r.qty), producedBefore: Number(r.produced_before),
      producedAfter: Number(r.produced_after), flagged: Boolean(r.flagged), productionDate: r.production_date ? String(r.production_date) : null, createdAt: String(r.created_at)
    })),
    batches: (bats ?? []).map(batchFromRow), pendingBatchIds: [], pendingRecordIds: [],
    id: String(plan.id), clientRequestId: String(plan.client_request_id ?? newId()), rowVersion: plan.row_version === null || plan.row_version === undefined ? null : Number(plan.row_version),
    planMonth: String(plan.plan_month), title: String(plan.title ?? ""), status: plan.status as PlanStatus, version: Number(plan.version),
    params: { ...defaultParams(String(plan.plan_month)), ...(plan.params ?? {}) }, settings: { lockProducedToActualMachine: settings.lockProducedToActualMachine !== false },
    machines, orders, manualConfirmations, rates: rates as RateRow[], poKo: poko as PoKoRow[], rolls: progress as RawRoll[],
    uploads: (ups ?? []).map((u: any) => ({ id: String(u.id), kind: u.kind, fileName: String(u.file_name), rows: Number(u.row_count), uploadedAt: String(u.uploaded_at) } as UploadMeta)),
    downtime, pendingHistory: [], createdBy: String(plan.created_by ?? ""), createdAt: String(plan.created_at), updatedAt: String(plan.updated_at)
  };
}

function batchFromRow(b: any): UploadBatch {
  return {
    id: String(b.id), kind: b.kind, mode: b.mode === "daily" || b.mode === "cumulative" ? b.mode : null, productionDate: b.production_date ? String(b.production_date) : null,
    fileName: String(b.file_name ?? ""), fileHash: String(b.file_hash ?? ""), rowsTotal: Number(b.rows_total ?? 0), rowsApplied: Number(b.rows_applied ?? 0),
    rowsSkipped: Number(b.rows_skipped ?? 0), summary: (b.summary ?? {}) as Record<string, number | string>, createdBy: String(b.created_by ?? ""), createdAt: String(b.created_at)
  };
}

/** The PO -> KO reference table (global, not tied to a monthly plan). Production Ord. = PO, Legacy No. = KO. */
export async function loadPoKoMap(): Promise<PoKoRow[]> {
  if (!isSupabaseConfigured || !supabase) return lsGet<PoKoRow[]>(LS_POKO, []);
  const rows = await fetchAll((f, t) => supabase!.from("po_ko_map").select("po_number,ko_number").order("po_number", { ascending: true }).range(f, t));
  return rows.map((r: any) => ({ legacyNo: String(r.ko_number), poNumber: String(r.po_number) }));
}

/** Saves PO->KO rows (upsert by PO, no duplicates), updates ko_number of existing orders and writes the upload history - in one database transaction. */
export async function savePoKoMap(rows: Array<{ po_number: string; ko_number: string }>, batch: UploadBatch): Promise<{ new: number; updated: number; unchanged: number; orders_updated: number }> {
  if (!isSupabaseConfigured || !supabase) {
    const cur = lsGet<PoKoRow[]>(LS_POKO, []);
    const map = new Map<string, string>();
    cur.forEach(r => map.set(r.poNumber, r.legacyNo));
    let n = 0, u = 0, same = 0;
    rows.forEach(r => { const p = map.get(r.po_number); if (p === undefined) n++; else if (p !== r.ko_number) u++; else same++; map.set(r.po_number, r.ko_number); });
    lsSet(LS_POKO, Array.from(map.entries()).map(([poNumber, legacyNo]) => ({ poNumber, legacyNo })));
    lsSet(LS_BATCHES, [...lsGet<UploadBatch[]>(LS_BATCHES, []), batch]);
    return { new: n, updated: u, unchanged: same, orders_updated: 0 };
  }
  await currentUserId();
  const { data, error } = await supabase.rpc("save_po_ko_map", { p: { rows, batch: { id: batch.id, file_name: batch.fileName, file_hash: batch.fileHash, rows_total: batch.rowsTotal, rows_applied: batch.rowsApplied, rows_skipped: batch.rowsSkipped, summary: batch.summary } } });
  if (error) throw new Error(friendlyDbError(error.message));
  const r = (data ?? {}) as { new?: number; updated?: number; unchanged?: number; orders_updated?: number };
  return { new: Number(r.new ?? 0), updated: Number(r.updated ?? 0), unchanged: Number(r.unchanged ?? 0), orders_updated: Number(r.orders_updated ?? 0) };
}

/** Upload history of the global reference data (PO->KO uploads). */
export async function listPoKoBatches(): Promise<UploadBatch[]> {
  if (!isSupabaseConfigured || !supabase) return lsGet<UploadBatch[]>(LS_BATCHES, []).slice().reverse();
  const { data, error } = await supabase.from("upload_batches").select("*").eq("kind", "po_ko").order("created_at", { ascending: false }).limit(100);
  if (error) throw error;
  return (data ?? []).map(batchFromRow);
}

export async function loadLatestUpload(kind: UploadKind): Promise<unknown[] | null> {
  if (!isSupabaseConfigured || !supabase) {
    const u = lsGet<Record<string, unknown[]>>(LS_UPLOADS, {});
    return u[kind] ?? null;
  }
  const { data, error } = await supabase.from("production_uploads").select("payload").eq("kind", kind).order("uploaded_at", { ascending: false }).limit(1);
  if (error) throw error;
  const rows = data && data[0] ? (data[0] as any).payload?.rows : null;
  return Array.isArray(rows) ? rows : null;
}

export function summaryOf(comp: Computed): Record<string, number> {
  const t = comp.final.totals;
  return {
    poCount: t.poCount, totalOrderQty: t.totalOrderQty, totalConfirmedQty: t.totalConfirmedQty, totalRemainingQty: t.totalRemainingQty,
    totalAllocatedQty: t.totalAllocatedQty, utilization: t.utilization, completed: t.completed, inProgress: t.inProgress, notStarted: t.notStarted,
    unallocated: t.unallocated, late: t.late
  };
}

function buildPayload(doc: PlanDoc, comp: Computed, status: PlanStatus, uploads: NewUpload[], snapshotLabel: string | null) {
  const inByPo = new Map<string, (typeof comp.inputs)[number]>();
  comp.inputs.forEach(i => inByPo.set(i.poNumber, i));
  const autoByPo = new Map<string, number | null>();
  comp.auto.orders.forEach(r => autoByPo.set(r.poNumber, r.state === "ALLOCATED" ? r.machineNo : null));
  const orders = doc.orders.map(o => {
    const i = inByPo.get(o.poNumber);
    return {
      line_no: o.line, po_number: o.poNumber, material_code: o.materialCode, description: o.description, greige_id: i?.greigeId ?? "", bar_gauge: i?.barGauge ?? "",
      gauge: gaugeOf(i?.barGauge ?? ""), order_qty: o.qty, rate_16h: i?.rate ?? null, priority: o.priority, due_date: o.dueDate, locked_machine_no: o.lockedMachine,
      sort_key_override: o.sortKeyOverride, sched_start: o.schedStart, sched_end: o.schedEnd, source: o.source, ko_number: comp.koByPo.get(o.poNumber) ?? ""
    };
  });
  const manualByPo = new Map<string, boolean>();
  doc.orders.forEach(o => manualByPo.set(o.poNumber, o.lockedMachine !== null));
  const allocations = comp.final.orders.map(r => ({
    po_number: r.poNumber, line_no: r.line, auto_machine_no: autoByPo.get(r.poNumber) ?? null, final_machine_no: r.state === "ALLOCATED" ? r.machineNo : null, is_manual: manualByPo.get(r.poNumber) ?? false,
    state: r.state, status: r.status, planned_qty: r.state === "ALLOCATED" ? r.remainingQty ?? 0 : 0, produced_qty: r.confirmedQty, remaining_qty: r.remainingQty ?? 0,
    run_hours: r.runHours, start_hours: r.startHours, end_hours: r.endHours, seq: r.seqOnMachine, planned_start: r.startDate, planned_end: r.endDate,
    schedule_status: r.finishesWithinMonth, priority: r.priority, changeover: r.changeover, within_month: r.finishesWithinMonth, note: r.note
  }));
  const agg = new Map<string, { qty: number; rolls: number; first: string | null; last: string | null; byMachine: Record<string, number> }>();
  comp.rolls.forEach(r => {
    if (r.poNumber === "") return;
    const a = agg.get(r.poNumber) ?? { qty: 0, rolls: 0, first: null, last: null, byMachine: {} };
    a.qty += r.mtrs; a.rolls += 1;
    if (r.prodDate) { if (a.first === null || r.prodDate < a.first) a.first = r.prodDate; if (a.last === null || r.prodDate > a.last) a.last = r.prodDate; }
    if (r.machineNo !== null) a.byMachine[String(r.machineNo)] = (a.byMachine[String(r.machineNo)] ?? 0) + r.mtrs;
    agg.set(r.poNumber, a);
  });
  const poSet = new Set(doc.orders.map(o => o.poNumber));
  const confirmations: unknown[] = [];
  agg.forEach((a, po) => {
    if (!poSet.has(po)) return; // production of POs that are not in this plan is kept in the uploaded rolls only
    const main = comp.actualMachine.get(po) ?? null;
    confirmations.push({ po_number: po, produced_qty: a.qty, roll_count: a.rolls, first_prod_date: a.first, last_prod_date: a.last, machine_no: main, by_machine: a.byMachine });
  });
  const manual = (doc.manualConfirmations ?? []).map(m => ({ id: m.id, po_number: m.poNumber, qty: m.qty, prod_date: m.prodDate, machine_no: m.machineNo, note: m.note }));
  const history = doc.pendingHistory.map(h => ({ client_id: h.id, po_number: h.poNumber, action: h.action, from_machine_no: h.fromMachine, to_machine_no: h.toMachine, detail: h.detail }));
  const rows: SnapshotRow[] = comp.final.orders.map(r => ({ po: r.poNumber, machine: r.machineNo, state: r.state, start: r.startDate, end: r.endDate, remaining: r.remainingQty ?? 0, auto: autoByPo.get(r.poNumber) ?? null }));
  const plan: Record<string, unknown> = {
    id: doc.id, plan_month: doc.planMonth, title: doc.title, status, params: doc.params, settings: doc.settings, machines: doc.machines, summary: summaryOf(comp)
  };
  // A NEW plan sends no version number: the database picks the next free one (atomic, per month). An EXISTING plan is updated by id.
  if (doc.id === "") plan.client_request_id = doc.clientRequestId;
  else if (doc.rowVersion !== null) plan.expected_row_version = doc.rowVersion;
  const payload: Record<string, unknown> = { plan, orders, allocations, confirmations, manual_confirmations: manual, history };
  const pb = new Set(doc.pendingBatchIds ?? []);
  const pr = new Set(doc.pendingRecordIds ?? []);
  const newBatches = (doc.batches ?? []).filter(b => pb.has(b.id)).map(b => ({
    id: b.id, kind: b.kind, mode: b.mode, production_date: b.productionDate, file_name: b.fileName, file_hash: b.fileHash, rows_total: b.rowsTotal, rows_applied: b.rowsApplied, rows_skipped: b.rowsSkipped, summary: b.summary
  }));
  const newRecords = (doc.productionRecords ?? []).filter(r => pr.has(r.id)).map(r => ({
    id: r.id, batch_id: r.batchId, po_number: r.poNumber, mode: r.mode, qty: r.qty, produced_before: r.producedBefore, produced_after: r.producedAfter, flagged: r.flagged, production_date: r.productionDate
  }));
  if (newBatches.length) payload.upload_batches = newBatches;
  if (newRecords.length) payload.production_records = newRecords;
  if (uploads.length) payload.uploads = uploads.map(u => ({ client_id: u.clientId, kind: u.kind, file_name: u.fileName, row_count: u.rows, payload: { rows: u.payload } }));
  if (snapshotLabel) payload.snapshot = { label: snapshotLabel, data: { rows } };
  return { payload, snapshotRows: rows };
}

/**
 * Saves the whole plan in ONE database transaction (RPC save_plan_state).
 *  - existing plan  -> UPDATE of that row (never an insert)
 *  - new plan       -> the database allocates the next version number for that month
 * Returns the saved plan including the database-assigned id, version and row_version.
 */
export async function savePlan(doc: PlanDoc, comp: Computed, opts: { status?: PlanStatus; uploads?: NewUpload[]; snapshotLabel?: string | null; who: string }): Promise<PlanDoc> {
  const status = opts.status ?? doc.status;
  const uploads = opts.uploads ?? [];
  const built = buildPayload(doc, comp, status, uploads, opts.snapshotLabel ?? null);
  const now = new Date().toISOString();
  const keepOrders = doc.orders.map(o => ({ ...o }));
  if (!isSupabaseConfigured || !supabase) {
    const plans = lsGet<Record<string, PlanDoc>>(LS_PLANS, {});
    let id = doc.id;
    let version = doc.version;
    let rowVersion = doc.rowVersion ?? 1;
    if (id === "") {
      const dup = Object.values(plans).find(p => p.clientRequestId === doc.clientRequestId);
      if (dup) { id = dup.id; version = dup.version; rowVersion = dup.rowVersion ?? 1; }
      else { id = newId(); version = nextVersion(Object.values(plans), doc.planMonth); rowVersion = 1; }
    } else {
      const stored = plans[id];
      if (!stored) throw new Error("Plan not found in this browser.");
      if (doc.rowVersion !== null && stored.rowVersion !== null && stored.rowVersion !== doc.rowVersion) throw new Error("CONFLICT: this plan was changed in another browser tab after you opened it. Reload the plan, then repeat your change.");
      rowVersion = (stored.rowVersion ?? 1) + 1;
    }
    const saved: PlanDoc = { ...doc, id, version, rowVersion, status, updatedAt: now, pendingHistory: [], pendingBatchIds: [], pendingRecordIds: [], title: doc.title || "", createdBy: doc.createdBy || opts.who,
      orders: keepOrders, uploads: [...doc.uploads, ...uploads.map(u => ({ id: u.clientId, kind: u.kind, fileName: u.fileName, rows: u.rows, uploadedAt: now }))] };
    saved.title = doc.title || defaultTitle(saved);
    (saved as unknown as { summary: Record<string, number> }).summary = summaryOf(comp);
    plans[id] = saved;
    lsSet(LS_PLANS, plans);
    const hist = lsGet<Record<string, HistoryEntry[]>>(LS_HISTORY, {});
    const have = new Set((hist[id] ?? []).map(h => h.id));
    hist[id] = [...(hist[id] ?? []), ...doc.pendingHistory.filter(h => !have.has(h.id))];
    lsSet(LS_HISTORY, hist);
    if (built.payload.snapshot) {
      const snaps = lsGet<Record<string, Snapshot[]>>(LS_SNAPS, {});
      snaps[id] = [{ id: newId(), label: opts.snapshotLabel ?? "", savedAt: now, savedBy: opts.who, data: { rows: built.snapshotRows } }, ...(snaps[id] ?? [])];
      lsSet(LS_SNAPS, snaps);
    }
    const stored = lsGet<Record<string, unknown[]>>(LS_UPLOADS, {});
    uploads.forEach(u => { stored[u.kind] = u.payload as unknown[]; });
    lsSet(LS_UPLOADS, stored);
    return { ...saved, downtime: doc.downtime };
  }
  await currentUserId();
  const { data, error } = await supabase.rpc("save_plan_state", { p: built.payload });
  if (error) throw new Error(friendlyDbError(error.message));
  const r = (data ?? {}) as { id?: string; version?: number; row_version?: number };
  if (!r.id) throw new Error("The database did not return the saved plan id. Run supabase/migrations/002_plan_versioning_orders_sync.sql in the Supabase SQL Editor.");
  const saved: PlanDoc = {
    ...doc, id: String(r.id), version: Number(r.version ?? doc.version), rowVersion: Number(r.row_version ?? 1), status, updatedAt: now, pendingHistory: [], pendingBatchIds: [], pendingRecordIds: [], title: doc.title,
    orders: keepOrders, uploads: [...doc.uploads, ...uploads.map(u => ({ id: u.clientId, kind: u.kind, fileName: u.fileName, rows: u.rows, uploadedAt: now }))]
  };
  saved.title = doc.title || defaultTitle(saved);
  return saved;
}

export interface AppSettings { usersEditAllPlans: boolean }

/** Shared workspace settings (admin switch "users may edit all plans"). Falls back to the default when migration 004 has not been run yet. */
export async function loadAppSettings(): Promise<AppSettings> {
  if (!isSupabaseConfigured || !supabase) return { usersEditAllPlans: lsGet<AppSettings>(LS_SETTINGS, { usersEditAllPlans: true }).usersEditAllPlans !== false };
  const { data, error } = await supabase.from("app_settings").select("key,value");
  if (error) return { usersEditAllPlans: true };
  const row = (data ?? []).find((r: any) => r.key === "users_edit_all_plans");
  return { usersEditAllPlans: row ? String(row.value) === "true" : true };
}

export async function saveUsersEditAll(value: boolean): Promise<void> {
  if (!isSupabaseConfigured || !supabase) { lsSet(LS_SETTINGS, { usersEditAllPlans: value }); return; }
  const { error } = await supabase.from("app_settings").upsert({ key: "users_edit_all_plans", value: value ? "true" : "false", updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) throw new Error(friendlyDbError(error.message));
}

/** Cheap check used to notice that the plan was changed from another device / login. */
export async function getPlanRowVersion(id: string): Promise<number | null> {
  if (!isSupabaseConfigured || !supabase) {
    const p = lsGet<Record<string, PlanDoc>>(LS_PLANS, {})[id];
    return p ? p.rowVersion ?? null : null;
  }
  const { data, error } = await supabase.from("monthly_plans").select("row_version").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return Number((data as any).row_version);
}

export function defaultTitle(doc: PlanDoc): string {
  const d = new Date(doc.planMonth + "T00:00:00");
  return `${d.toLocaleString("en-GB", { month: "long", year: "numeric" })} production plan${doc.version > 1 ? " v" + doc.version : ""}`;
}

export function friendlyDbError(message: string): string {
  // The exact database message is always kept at the end, so the real cause (which table / rule) is visible.
  const raw = ` [Database says: ${message}]`;
  if (/^CONFLICT/i.test(message)) return message;
  if (/uq_upload_batches_production_once/i.test(message)) return `This production file was already processed for the same day and mode - it cannot be processed twice.${raw}`;
  if (/save_po_ko_map/i.test(message) && /does not exist|Could not find/i.test(message)) return `The database function save_po_ko_map is missing. Run supabase/migrations/003_machine_hours_po_ko_production_uploads.sql in the Supabase SQL Editor.${raw}`;
  if (/duplicate key.*monthly_plans_plan_month_version_key/i.test(message)) return `Two saves tried to use the same month/version. Run supabase/migrations/002_plan_versioning_orders_sync.sql (the database now chooses the version itself), then try again.${raw}`;
  if (/row.level security|violates row-level/i.test(message)) return `The database refused this change (Row Level Security). Run supabase/fix_planning_save.sql in the Supabase SQL Editor, and check your role in the profiles table.${raw}`;
  if (/permission denied/i.test(message)) return `The database refused this change (missing permission). Run supabase/schema.sql and then supabase/fix_planning_save.sql in the Supabase SQL Editor.${raw}`;
  if (/save_plan_state/i.test(message) && /does not exist|Could not find/i.test(message)) return `The database function save_plan_state is missing. Run supabase/schema.sql in the Supabase SQL Editor.${raw}`;
  if (/relation .* does not exist|Could not find the table/i.test(message)) return `A planning table is missing. Run supabase/schema.sql in the Supabase SQL Editor.${raw}`;
  return message;
}

export async function listHistory(planId: string): Promise<Array<HistoryEntry & { email: string }>> {
  if (!isSupabaseConfigured || !supabase) {
    const hist = lsGet<Record<string, HistoryEntry[]>>(LS_HISTORY, {});
    return (hist[planId] ?? []).map(h => ({ ...h, email: h.by })).reverse();
  }
  const { data, error } = await supabase.from("allocation_history").select("*").eq("plan_id", planId).order("changed_at", { ascending: false }).limit(500);
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: String(r.id), at: String(r.changed_at), by: String(r.changed_by ?? ""), email: String(r.changed_by_email ?? ""), poNumber: String(r.po_number ?? ""), action: r.action,
    fromMachine: r.from_machine_no === null ? null : Number(r.from_machine_no), toMachine: r.to_machine_no === null ? null : Number(r.to_machine_no), detail: String(r.detail ?? "")
  }));
}

export async function listSnapshots(planId: string): Promise<Snapshot[]> {
  if (!isSupabaseConfigured || !supabase) return lsGet<Record<string, Snapshot[]>>(LS_SNAPS, {})[planId] ?? [];
  const { data, error } = await supabase.from("plan_snapshots").select("*").eq("plan_id", planId).order("saved_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ id: String(r.id), label: String(r.label ?? ""), savedAt: String(r.saved_at), savedBy: String(r.saved_by ?? ""), data: r.snapshot as { rows: SnapshotRow[] } }));
}

// ---- users (admin) -------------------------------------------------------------------------

export async function listProfiles(): Promise<ProfileRow[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("profiles").select("id,email,full_name,role,permissions").order("email", { ascending: true });
  if (error) {
    // Graceful fallback if migration 007 hasn't added the permissions column yet
    if (/permissions/i.test(error.message)) {
      const fb = await supabase.from("profiles").select("id,email,full_name,role").order("email", { ascending: true });
      if (fb.error) throw fb.error;
      return (fb.data ?? []) as ProfileRow[];
    }
    throw error;
  }
  return (data ?? []) as ProfileRow[];
}

export async function updateProfileRole(id: string, role: "admin" | "boss" | "user"): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from("profiles").update({ role }).eq("id", id);
  if (error) throw error;
}

export async function adminUpdateUserPermissions(
  id: string,
  role: "admin" | "boss" | "user",
  permissions: UserPermissions
): Promise<void> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { error } = await supabase.rpc("admin_update_user_permissions", {
    p_user_id: id,
    p_role: role,
    p_permissions: permissions
  });
  if (error) {
    if (/admin_update_user_permissions/i.test(error.message) && /does not exist|Could not find/i.test(error.message)) {
      throw new Error("Run supabase/migrations/007_admin_users_and_viewer_role.sql in the Supabase SQL Editor first.");
    }
    throw new Error(error.message);
  }
}

export async function adminCreateUser(
  email: string,
  password: string,
  fullName: string,
  role: "admin" | "boss" | "user",
  permissions: UserPermissions
): Promise<ProfileRow> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.rpc("admin_create_user", {
    p_email: email.trim().toLowerCase(),
    p_password: password,
    p_full_name: fullName.trim(),
    p_role: role,
    p_permissions: permissions
  });
  if (error) {
    if (/admin_create_user/i.test(error.message) && /does not exist|Could not find/i.test(error.message)) {
      throw new Error("The admin_create_user database function is missing. Run supabase/migrations/007_admin_users_and_viewer_role.sql in the Supabase SQL Editor first.");
    }
    throw new Error(error.message);
  }
  return data as ProfileRow;
}

export async function adminUpdateUserPassword(id: string, newPassword: string): Promise<void> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { error } = await supabase.rpc("admin_update_user_password", {
    p_user_id: id,
    p_new_password: newPassword
  });
  if (error) throw new Error(error.message);
}

export async function adminDeleteUser(id: string): Promise<void> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { error } = await supabase.rpc("admin_delete_user", {
    p_user_id: id
  });
  if (error) throw new Error(error.message);
}

export type { RawOrderRow };
