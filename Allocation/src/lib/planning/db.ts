// Persistence for the planning module. With Supabase configured everything is stored in PostgreSQL (tables in
// supabase/schema.sql, written through the transactional function save_plan_state). Without Supabase credentials the
// same API falls back to this browser's localStorage so the app can still be previewed locally.
import { isSupabaseConfigured, supabase } from "../supabase.ts";
import type { MachineDef, PoKoRow, RateRow, RawOrderRow } from "./types.ts";
import type { Computed, Downtime, HistoryEntry, ManualConfirmation, PlanDoc, PlanOrder, PlanStatus, UploadMeta } from "./plan.ts";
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

export interface ProfileRow { id: string; email: string | null; full_name: string; role: "admin" | "boss" | "user" }

const LS_PLANS = "wk-planning-plans-v1";
const LS_HISTORY = "wk-planning-history-v1";
const LS_SNAPS = "wk-planning-snapshots-v1";
const LS_MACHINES = "wk-planning-machines-v1";
const LS_DOWNTIME = "wk-planning-downtime-v1";
const LS_UPLOADS = "wk-planning-uploads-v1";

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
    efficiency: r.efficiency === null || r.efficiency === undefined ? null : Number(r.efficiency), active: Boolean(r.active), sortOrder: Number(r.sort_order)
  };
}

export async function loadMachineMaster(): Promise<MachineDef[]> {
  if (!isSupabaseConfigured || !supabase) return lsGet<MachineDef[]>(LS_MACHINES, DEFAULT_MACHINES);
  const { data, error } = await supabase.from("machine_master").select("*").order("sort_order", { ascending: true });
  if (error) throw error;
  const rows = (data ?? []).map(machineFromRow);
  return rows.length ? rows : DEFAULT_MACHINES;
}

export async function saveMachineMaster(list: MachineDef[]): Promise<void> {
  const clean = list.map(m => ({ ...m, gauge: gaugeOf(m.group), bar: barOf(m.group) }));
  if (!isSupabaseConfigured || !supabase) { lsSet(LS_MACHINES, clean); return; }
  const rows = clean.map(m => ({
    machine_no: m.machineNo, bar_gauge: m.group, gauge: m.gauge, bars: m.bar, avail_days: m.availDays, efficiency: m.efficiency, active: m.active,
    sort_order: m.sortOrder, updated_at: new Date().toISOString()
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
    p.params = { ...defaultParams(p.planMonth), ...p.params };
    return p;
  }
  const { data: plan, error } = await supabase.from("monthly_plans").select("*").eq("id", id).single();
  if (error) throw error;
  const { data: ords, error: e2 } = await supabase.from("production_orders").select("*").eq("plan_id", id).order("line_no", { ascending: true });
  if (e2) throw e2;
  const { data: ups, error: e3 } = await supabase.from("production_uploads").select("id,kind,file_name,row_count,uploaded_at").eq("plan_id", id).order("uploaded_at", { ascending: false });
  if (e3) throw e3;
  const { data: mans, error: e4 } = await supabase.from("manual_confirmations").select("*").eq("plan_id", id).order("created_at", { ascending: true });
  if (e4) throw e4;
  const latest = async (kind: UploadKind): Promise<any[]> => {
    const { data: d, error: e } = await supabase!.from("production_uploads").select("payload").eq("plan_id", id).eq("kind", kind).order("uploaded_at", { ascending: false }).limit(1);
    if (e) throw e;
    const rows = d && d[0] ? (d[0] as any).payload?.rows : [];
    return Array.isArray(rows) ? rows : [];
  };
  const [rates, poko, progress] = await Promise.all([latest("rates"), latest("poko"), latest("progress")]);
  const downtime = await loadDowntime();
  const machines = Array.isArray(plan.machines) && plan.machines.length ? (plan.machines as MachineDef[]) : machinesFallback;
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
    id: String(plan.id), clientRequestId: String(plan.client_request_id ?? newId()), rowVersion: plan.row_version === null || plan.row_version === undefined ? null : Number(plan.row_version),
    planMonth: String(plan.plan_month), title: String(plan.title ?? ""), status: plan.status as PlanStatus, version: Number(plan.version),
    params: { ...defaultParams(String(plan.plan_month)), ...(plan.params ?? {}) }, settings: { lockProducedToActualMachine: settings.lockProducedToActualMachine !== false },
    machines, orders, manualConfirmations, rates: rates as RateRow[], poKo: poko as PoKoRow[], rolls: progress as RawRoll[],
    uploads: (ups ?? []).map((u: any) => ({ id: String(u.id), kind: u.kind, fileName: String(u.file_name), rows: Number(u.row_count), uploadedAt: String(u.uploaded_at) } as UploadMeta)),
    downtime, pendingHistory: [], createdBy: String(plan.created_by ?? ""), createdAt: String(plan.created_at), updatedAt: String(plan.updated_at)
  };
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
      sort_key_override: o.sortKeyOverride, sched_start: o.schedStart, sched_end: o.schedEnd, source: o.source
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
    const saved: PlanDoc = { ...doc, id, version, rowVersion, status, updatedAt: now, pendingHistory: [], title: doc.title || "", createdBy: doc.createdBy || opts.who,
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
    ...doc, id: String(r.id), version: Number(r.version ?? doc.version), rowVersion: Number(r.row_version ?? 1), status, updatedAt: now, pendingHistory: [], title: doc.title,
    orders: keepOrders, uploads: [...doc.uploads, ...uploads.map(u => ({ id: u.clientId, kind: u.kind, fileName: u.fileName, rows: u.rows, uploadedAt: now }))]
  };
  saved.title = doc.title || defaultTitle(saved);
  return saved;
}

export function defaultTitle(doc: PlanDoc): string {
  const d = new Date(doc.planMonth + "T00:00:00");
  return `${d.toLocaleString("en-GB", { month: "long", year: "numeric" })} production plan${doc.version > 1 ? " v" + doc.version : ""}`;
}

export function friendlyDbError(message: string): string {
  // The exact database message is always kept at the end, so the real cause (which table / rule) is visible.
  const raw = ` [Database says: ${message}]`;
  if (/^CONFLICT/i.test(message)) return message;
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
  const { data, error } = await supabase.from("profiles").select("id,email,full_name,role").order("email", { ascending: true });
  if (error) throw error;
  return (data ?? []) as ProfileRow[];
}

export async function updateProfileRole(id: string, role: "admin" | "boss" | "user"): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from("profiles").update({ role }).eq("id", id);
  if (error) throw error;
}

export type { RawOrderRow };
