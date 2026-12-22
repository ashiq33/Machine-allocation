// Plan document model + all pure operations on it (compute, validate, change machine, reorder, schedule).
import type {
  EngineResult, MachineDef, OrderInput, OrderResult, PlanParams, PoKoRow, RateRow, RollRow, ValidationIssue
} from "./types.ts";
import { runAllocation, machineCapacity } from "./engine.ts";
import {
  barGaugeFromDescription, buildPoKoMap, buildRateMap, confirmedByPo, dominantMachineByPo, gaugeOf, barOf,
  greigeFromDescription, resolveRolls
} from "./derive.ts";
import { monthEndIso, monthStartIso, networkDaysIntl } from "./dates.ts";
import type { RawRoll } from "./parse.ts";

export type PlanStatus = "draft" | "confirmed" | "archived";

export interface PlanSettings {
  /** Orders with confirmed production are locked to the machine that produced them (what the workbook does by hand in column U). */
  lockProducedToActualMachine: boolean;
}

/** Original uploaded order row + the manual inputs the user can change afterwards. */
export interface PlanOrder {
  /** Database id (stable across saves). Empty for an order that was never saved. */
  id?: string;
  /** "upload" = came from an Excel file, "manual" = typed in Order Management. */
  source: "upload" | "manual";
  line: number;
  poNumber: string;
  materialCode: string;
  description: string;
  qty: number | null;
  priority: number | null;
  dueDate: string | null;
  lockedMachine: number | null; // MANUAL machine (separate from the automatic allocation)
  sortKeyOverride: number | null;
  schedStart: string | null; // manual schedule override
  schedEnd: string | null;
}

/** A production confirmation entered by hand (added to the rolls of the uploaded production sheet). */
export interface ManualConfirmation {
  id: string;
  poNumber: string;
  qty: number;
  prodDate: string | null;
  machineNo: number | null;
  note: string;
  createdBy: string;
  createdAt: string;
}

/** One processed upload (machine allocation / production quantities / PO->KO). History is kept forever. */
export interface UploadBatch {
  id: string;
  kind: "machine_alloc" | "production_qty" | "po_ko";
  mode: "cumulative" | "daily" | null;
  productionDate: string | null;
  fileName: string;
  fileHash: string;
  rowsTotal: number;
  rowsApplied: number;
  rowsSkipped: number;
  summary: Record<string, number | string>;
  createdBy: string;
  createdAt: string;
}

/** Actual production uploaded for one PO in one Production Upload (the ledger behind the Produced column). */
export interface ProductionRecord {
  id: string;
  batchId: string;
  poNumber: string;
  mode: "cumulative" | "daily";
  qty: number;
  producedBefore: number;
  producedAfter: number;
  flagged: boolean;
  productionDate: string | null;
  createdAt: string;
}

export interface Downtime {
  id: string;
  machineNo: number;
  start: string;
  end: string;
  reason: string;
}

export interface UploadMeta {
  id: string;
  kind: "orders" | "rates" | "poko" | "progress";
  fileName: string;
  uploadedAt: string;
  rows: number;
}

export interface HistoryEntry {
  id: string;
  at: string;
  by: string;
  poNumber: string;
  action: "machine_hours" | "machine_upload" | "production_upload" | "po_ko_upload" | "auto" | "manual_change" | "reset" | "undo" | "schedule" | "reorder" | "upload" | "confirm" | "params" | "order_add" | "order_update" | "order_delete" | "confirmation" | "new_version";
  fromMachine: number | null;
  toMachine: number | null;
  detail: string;
}

export interface PlanDoc {
  id: string; // "" until first saved
  /** Sent with the first save only: a repeated click / retry with the same key returns the same plan instead of a second one. */
  clientRequestId: string;
  /** Database row_version when the plan was loaded / last saved (optimistic concurrency). null = never saved. */
  rowVersion: number | null;
  planMonth: string; // YYYY-MM-01
  title: string;
  status: PlanStatus;
  /** 0 = not saved yet (the DATABASE chooses the next free version number when it is saved). */
  version: number;
  params: PlanParams;
  settings: PlanSettings;
  machines: MachineDef[];
  orders: PlanOrder[];
  manualConfirmations: ManualConfirmation[];
  /** Production Upload ledger (cumulative / daily quantities per PO) and the history of uploads. */
  productionRecords: ProductionRecord[];
  batches: UploadBatch[];
  /** ids of batches / records that are not saved in the database yet. */
  pendingBatchIds: string[];
  pendingRecordIds: string[];
  rates: RateRow[];
  poKo: PoKoRow[];
  rolls: RawRoll[];
  uploads: UploadMeta[];
  downtime: Downtime[];
  pendingHistory: HistoryEntry[]; // not yet saved
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_MACHINES: MachineDef[] = (() => {
  // Exact machine list and order of the workbook's Machines sheet (order matters for tie-breaking).
  const spec: Array<[number, string]> = [
    [1101, "2BAR 28G"], [1102, "2BAR 28G"], [1103, "2BAR 28G"], [1104, "2BAR 28G"],
    [1107, "2BAR 32G"], [1108, "2BAR 32G"], [1109, "2BAR 32G"], [1110, "2BAR 32G"],
    [1105, "3BAR 28G"], [1106, "3BAR 28G"], [1113, "3BAR 28G"], [1114, "3BAR 28G"], [1115, "3BAR 28G"], [1116, "3BAR 28G"], [1117, "3BAR 28G"], [1118, "3BAR 28G"],
    [1111, "4BAR 28G"], [1112, "4BAR 28G"], [1119, "7BAR 22G"]
  ];
  return spec.map(([no, g], i) => ({ machineNo: no, group: g, gauge: gaugeOf(g), bar: barOf(g), availDays: null, efficiency: null, active: true, workingHours: null, sortOrder: i + 1 }));
})();

export function defaultParams(monthIso: string): PlanParams {
  const start = monthStartIso(monthIso);
  return {
    hoursPerDay: 16, defaultDays: 26, defaultEfficiency: 1, planStart: start, planEnd: monthEndIso(start), weekendCode: 16,
    holidays: [], autoDays: false, matchLevel: "GAUGE", stickinessHours: 16, overloadThreshold: 1, warnThreshold: 0.9, hoursTolerance: 1, completedToleranceM: 50,
    expectedMachines: 19, expected28: 14, expected32: 4, expected22: 1
  };
}

export function holidayDates(params: PlanParams): string[] {
  return (params.holidays ?? []).map(h => h.date);
}

/** Working days of the plan month after the weekly day off and the holidays. */
export function calendarWorkingDays(params: PlanParams): number {
  return networkDaysIntl(params.planStart, params.planEnd, params.weekendCode, holidayDates(params));
}

/** If "autoDays" is on, available days follow the calendar. */
export function withAutoDays(params: PlanParams): PlanParams {
  return params.autoDays ? { ...params, defaultDays: calendarWorkingDays(params) } : params;
}

export function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function emptyDoc(monthIso: string, machines: MachineDef[]): PlanDoc {
  const now = new Date().toISOString();
  return {
    id: "", clientRequestId: newId(), rowVersion: null, planMonth: monthStartIso(monthIso), title: "", status: "draft", version: 0, params: defaultParams(monthIso),
    settings: { lockProducedToActualMachine: true }, machines: machines.map(m => ({ ...m })), orders: [], manualConfirmations: [], productionRecords: [], batches: [], pendingBatchIds: [], pendingRecordIds: [], rates: [], poKo: [], rolls: [],
    uploads: [], downtime: [], pendingHistory: [], createdBy: "", createdAt: now, updatedAt: now
  };
}

// ---- compute --------------------------------------------------------------------------------

export interface Computed {
  /** Result including the user's manual machine changes. */
  final: EngineResult;
  /** Pure automatic result (manual locks / reorders removed) - what the workbook gives with column U empty. */
  auto: EngineResult;
  inputs: OrderInput[];
  rolls: RollRow[];
  confirmed: Map<string, number>;
  actualMachine: Map<string, number>;
  unmatchedRolls: RollRow[];
  duplicateRollIds: string[];
  rateMissingGreiges: string[];
  /** PO -> KO (legacy order) */
  koByPo: Map<string, string>;
}

export function buildInputs(doc: PlanDoc, withManual: boolean): { inputs: OrderInput[]; rolls: RollRow[]; confirmed: Map<string, number>; actualMachine: Map<string, number> } {
  const rateMap = buildRateMap(doc.rates);
  const poKo = buildPoKoMap(doc.poKo);
  const manualRolls: RollRow[] = (doc.manualConfirmations ?? []).map(m => ({
    rollId: "MANUAL-" + m.id, knitOrder: "", poNumber: m.poNumber.trim(), mtrs: m.qty, kg: 0, machineNo: m.machineNo, prodDate: m.prodDate
  }));
  const rolls = resolveRolls(doc.rolls, poKo).concat(manualRolls);
  const confirmed = confirmedByPo(rolls);
  // Track the latest production date present in rolls for each PO (ISO YYYY-MM-DD) so a stale
  // cumulative Production Upload record never silently overwrites newer Extract roll data.
  const latestRollDate = new Map<string, string>();
  for (const r of rolls) {
    if (!r.poNumber || !r.prodDate) continue;
    const d = String(r.prodDate).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const prev = latestRollDate.get(r.poNumber) ?? "";
    if (d > prev) latestRollDate.set(r.poNumber, d);
  }
  // Production Upload ledger, in upload order: a CUMULATIVE record replaces the produced total of the PO
  // only when it is at least as recent as the PO's latest roll date; a DAILY record adds to it.
  // (rolls + manual confirmations form the starting total; the two upload methods are never mixed inside one record.)
  const appliedCumulative = new Set<string>();
  const latestRecByPo = new Map<string, { mode: string; qty: number; productionDate: string }[]>();
  for (const rec of doc.productionRecords ?? []) {
    const list = latestRecByPo.get(rec.poNumber) ?? [];
    list.push({ mode: rec.mode, qty: rec.qty, productionDate: String(rec.productionDate ?? "").trim().slice(0, 10) });
    latestRecByPo.set(rec.poNumber, list);
  }
  for (const [po, recs] of latestRecByPo) {
    const rollDate = latestRollDate.get(po) ?? "";
    const rollQty = confirmed.get(po) ?? 0;
    let total = rollQty;
    for (const rec of recs) {
      if (rec.mode === "cumulative") {
        // Ignore a stale cumulative record when Extract rolls contain newer production dates for this PO.
        if (rollDate && rec.productionDate && rec.productionDate < rollDate) {
          if (!appliedCumulative.has(po)) total = rollQty;
          continue;
        }
        total = rec.qty;
        appliedCumulative.add(po);
      } else {
        total += rec.qty;
      }
    }
    confirmed.set(po, total);
  }
  const actual = dominantMachineByPo(rolls);
  const inputs: OrderInput[] = doc.orders.map(o => {
    const greige = greigeFromDescription(o.description);
    const rate = greige === "" ? null : rateMap.get(greige.toUpperCase()) ?? null;
    const conf = confirmed.get(o.poNumber) ?? 0;
    let lock: number | null = null;
    if (doc.settings.lockProducedToActualMachine && conf > 0) lock = actual.get(o.poNumber) ?? null;
    if (withManual && o.lockedMachine !== null) lock = o.lockedMachine;
    return {
      line: o.line, poNumber: o.poNumber, materialCode: o.materialCode, description: o.description, greigeId: greige, rate, qty: o.qty,
      barGauge: barGaugeFromDescription(o.description), confirmedQty: conf, lockedMachine: lock,
      priority: withManual ? o.priority : null, dueDate: withManual ? o.dueDate : null, sortKeyOverride: withManual ? o.sortKeyOverride : null
    };
  });
  return { inputs, rolls, confirmed, actualMachine: actual };
}

/** PO -> KO from the PO->KO mapping (Production Ord. = PO, Legacy No. = KO). */
export function koMap(doc: PlanDoc): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of doc.poKo) if (!m.has(r.poNumber)) m.set(r.poNumber, r.legacyNo);
  return m;
}

export function computePlan(doc: PlanDoc): Computed {
  const fin = buildInputs(doc, true);
  const aut = buildInputs(doc, false);
  const machines = doc.machines;
  const final = runAllocation({ params: doc.params, machines, orders: fin.inputs });
  const auto = runAllocation({ params: doc.params, machines, orders: aut.inputs });
  const unmatched = fin.rolls.filter(r => r.poNumber === "");
  const seen = new Map<string, number>();
  fin.rolls.forEach(r => { if (r.rollId !== "") seen.set(r.rollId, (seen.get(r.rollId) ?? 0) + 1); });
  const dups: string[] = [];
  seen.forEach((n, k) => { if (n > 1) dups.push(k); });
  const missing: string[] = [];
  fin.inputs.forEach(i => { if (i.rate === null && i.greigeId !== "" && missing.indexOf(i.greigeId) < 0) missing.push(i.greigeId); });
  const koByPo = koMap(doc);
  for (const r of final.orders) r.ko = koByPo.get(r.poNumber) ?? "";
  for (const r of auto.orders) r.ko = koByPo.get(r.poNumber) ?? "";
  return { final, auto, koByPo, inputs: fin.inputs, rolls: fin.rolls, confirmed: fin.confirmed, actualMachine: fin.actualMachine, unmatchedRolls: unmatched, duplicateRollIds: dups, rateMissingGreiges: missing };
}

// ---- machine change -------------------------------------------------------------------------

export interface ChangeCheck { ok: boolean; message: string; warning?: string }

export function machineChoicesFor(doc: PlanDoc, o: OrderResult): MachineDef[] {
  return doc.machines.filter(m => m.active && m.gauge === o.gauge && (doc.params.matchLevel === "GAUGE" || o.bar === "" || m.bar === o.bar));
}

/** Validates a manual machine selection BEFORE it is applied. */
export function checkMachineChange(doc: PlanDoc, o: OrderResult, machineNo: number): ChangeCheck {
  const m = doc.machines.find(x => x.machineNo === machineNo);
  if (!m) return { ok: false, message: `Machine ${machineNo} does not exist in the machine master.` };
  if (!m.active) return { ok: false, message: `Machine ${machineNo} is not active / available.` };
  if (o.status === "Completed") return { ok: false, message: `PO ${o.poNumber} is already completed - it is released from its machine and cannot be moved.` };
  if (o.gauge === "") return { ok: false, message: `PO ${o.poNumber} has no gauge, so no machine is compatible.` };
  if (m.gauge !== o.gauge) return { ok: false, message: `Machine ${machineNo} is ${m.gauge}; PO ${o.poNumber} needs ${o.gauge}. A ${m.gauge} machine cannot run a ${o.gauge} order.` };
  if (doc.params.matchLevel === "BAR+GAUGE" && o.bar !== "" && m.bar !== o.bar) return { ok: false, message: `Machine ${machineNo} is ${m.bar}; PO ${o.poNumber} needs ${o.bar} (bar rule is on).` };
  const dt = doc.downtime.filter(d => d.machineNo === machineNo);
  const warn = dt.length ? `Machine ${machineNo} has ${dt.length} downtime entr${dt.length === 1 ? "y" : "ies"} - check the Gantt chart for conflicts.` : undefined;
  return { ok: true, message: "OK", warning: warn };
}

function cloneDoc(doc: PlanDoc): PlanDoc {
  return {
    ...doc, orders: doc.orders.map(o => ({ ...o })), manualConfirmations: (doc.manualConfirmations ?? []).map(m => ({ ...m })),
    productionRecords: (doc.productionRecords ?? []).slice(), batches: (doc.batches ?? []).slice(), pendingBatchIds: (doc.pendingBatchIds ?? []).slice(), pendingRecordIds: (doc.pendingRecordIds ?? []).slice(),
    machines: doc.machines.map(m => ({ ...m })),
    pendingHistory: doc.pendingHistory.slice(), downtime: doc.downtime.slice(),
    params: { ...doc.params }, settings: { ...doc.settings }
  };
}

function hist(doc: PlanDoc, who: string, e: Omit<HistoryEntry, "id" | "at" | "by">) {
  doc.pendingHistory.push({ id: newId(), at: new Date().toISOString(), by: who, ...e });
}

/**
 * Manual machine change. This is the workbook's "type a machine number in Orders column U": the order is locked to
 * the machine and everything else is recalculated by the engine. With `freezeOthers` every other order keeps the machine it
 * currently has (so only this order moves).
 */
export function applyMachineChange(doc: PlanDoc, current: EngineResult, poNumber: string, machineNo: number | null, freezeOthers: boolean, who: string): PlanDoc {
  const next = cloneDoc(doc);
  const before = current.orders.find(r => r.poNumber === poNumber);
  if (freezeOthers) {
    for (const o of next.orders) {
      if (o.poNumber === poNumber) continue;
      const r = current.orders.find(x => x.poNumber === o.poNumber);
      if (r && r.state === "ALLOCATED" && r.machineNo !== null && o.lockedMachine === null) o.lockedMachine = r.machineNo;
    }
  }
  const target = next.orders.find(o => o.poNumber === poNumber);
  if (target) target.lockedMachine = machineNo;
  hist(next, who, {
    poNumber, action: machineNo === null ? "reset" : "manual_change", fromMachine: before?.machineNo ?? null, toMachine: machineNo,
    detail: machineNo === null ? "Manual machine removed - back to automatic allocation" : `Moved to machine ${machineNo}${freezeOthers ? " (other orders frozen)" : ""}`
  });
  return next;
}

/** Remove every manual change (machine locks, reorders, priorities, schedule overrides). */
export function resetToAutomatic(doc: PlanDoc, who: string): PlanDoc {
  const next = cloneDoc(doc);
  for (const o of next.orders) { o.lockedMachine = null; o.sortKeyOverride = null; o.priority = null; o.dueDate = null; o.schedStart = null; o.schedEnd = null; }
  hist(next, who, { poNumber: "*", action: "reset", fromMachine: null, toMachine: null, detail: "All manual changes removed - automatic allocation restored" });
  return next;
}

/** Swap the position of an order with its neighbour on the same machine (locks both to that machine). */
export function applyReorder(doc: PlanDoc, current: EngineResult, poNumber: string, direction: -1 | 1, who: string): { doc: PlanDoc; message: string } {
  const me = current.orders.find(r => r.poNumber === poNumber);
  if (!me || me.state !== "ALLOCATED" || me.machineNo === null) return { doc, message: "Only allocated orders can be re-ordered." };
  const mates = current.orders.filter(r => r.state === "ALLOCATED" && r.machineNo === me.machineNo).sort((a, b) => (a.seqOnMachine as number) - (b.seqOnMachine as number));
  const idx = mates.findIndex(r => r.poNumber === poNumber);
  const other = mates[idx + direction];
  if (!other) return { doc, message: direction < 0 ? "Already first on this machine." : "Already last on this machine." };
  const next = cloneDoc(doc);
  const a = next.orders.find(o => o.poNumber === me.poNumber) as PlanOrder;
  const b = next.orders.find(o => o.poNumber === other.poNumber) as PlanOrder;
  // The engine processes orders by sort key, so exchanging the two keys exchanges their sequence and nothing else moves.
  a.sortKeyOverride = other.sortKey;
  b.sortKeyOverride = me.sortKey;
  a.lockedMachine = me.machineNo;
  b.lockedMachine = me.machineNo;
  hist(next, who, { poNumber, action: "reorder", fromMachine: me.machineNo, toMachine: me.machineNo, detail: `Moved ${direction < 0 ? "earlier" : "later"} on machine ${me.machineNo} (swapped with PO ${other.poNumber})` });
  return { doc: next, message: "" };
}

export function setSchedule(doc: PlanDoc, poNumber: string, start: string | null, end: string | null, who: string): PlanDoc {
  const next = cloneDoc(doc);
  const o = next.orders.find(x => x.poNumber === poNumber);
  if (o) { o.schedStart = start; o.schedEnd = end; }
  hist(next, who, { poNumber, action: "schedule", fromMachine: null, toMachine: null, detail: `Schedule override: ${start ?? "auto"} to ${end ?? "auto"}` });
  return next;
}

export function setPriority(doc: PlanDoc, poNumber: string, priority: number | null, who: string): PlanDoc {
  const next = cloneDoc(doc);
  const o = next.orders.find(x => x.poNumber === poNumber);
  if (o) o.priority = priority;
  hist(next, who, { poNumber, action: "schedule", fromMachine: null, toMachine: null, detail: `Priority set to ${priority ?? "default (2)"}` });
  return next;
}

// ---- schedule view (Gantt) ------------------------------------------------------------------

export type BarKind = "planned" | "progress" | "completed" | "delayed";

export interface GanttJob {
  poNumber: string;
  machineNo: number;
  start: string;
  end: string;
  kind: BarKind;
  percent: number; // 0..1
  qty: number;
  confirmed: number;
  remaining: number;
  description: string;
  gauge: string;
  hours: number;
  status: string;
  /** Legacy order (KO) of the PO, "" if unmapped. */
  ko: string;
  /** First / last day with real production (from rolls + confirmations), null if none. */
  actualStart: string | null;
  actualEnd: string | null;
  manualSchedule: boolean;
  manualMachine: boolean;
  conflict: boolean;
  overrunsMonth: boolean;
}

export interface GanttData {
  jobs: GanttJob[];
  unallocated: OrderResult[];
  conflicts: string[];
}

export function buildGantt(doc: PlanDoc, comp: Computed, today: string): GanttData {
  const jobs: GanttJob[] = [];
  const conflicts: string[] = [];
  const byPo = new Map<string, PlanOrder>();
  doc.orders.forEach(o => byPo.set(o.poNumber, o));
  const rollDates = new Map<string, { first: string; last: string }>();
  comp.rolls.forEach(r => {
    if (r.poNumber === "" || !r.prodDate) return;
    const d = rollDates.get(r.poNumber);
    if (!d) rollDates.set(r.poNumber, { first: r.prodDate, last: r.prodDate });
    else { if (r.prodDate < d.first) d.first = r.prodDate; if (r.prodDate > d.last) d.last = r.prodDate; }
  });
  (doc.productionRecords ?? []).forEach(rec => {
    if (!rec.productionDate) return;
    const d = rollDates.get(rec.poNumber);
    if (!d) rollDates.set(rec.poNumber, { first: rec.productionDate, last: rec.productionDate });
    else { if (rec.productionDate < d.first) d.first = rec.productionDate; if (rec.productionDate > d.last) d.last = rec.productionDate; }
  });
  const tol = doc.params.completedToleranceM;
  for (const r of comp.final.orders) {
    const po = byPo.get(r.poNumber);
    const pct = r.qty && r.qty > 0 ? Math.min(1, r.confirmedQty / r.qty) : 0; // real progress: confirmed production / order quantity
    const act = rollDates.get(r.poNumber) ?? null;
    if (r.state === "ALLOCATED" && r.machineNo !== null && r.startDate && r.endDate) {
      const s = po?.schedStart ?? r.startDate;
      const e = po?.schedEnd ?? r.endDate;
      const manualSched = Boolean(po && (po.schedStart || po.schedEnd));
      const remaining = r.remainingQty ?? 0;
      // Not started / In progress / Delayed (past the planned completion date with quantity still remaining)
      let kind: BarKind = r.status === "In progress" ? "progress" : "planned";
      if (e < today && remaining > tol) kind = "delayed";
      jobs.push({
        poNumber: r.poNumber, machineNo: r.machineNo, start: s <= e ? s : e, end: s <= e ? e : s, kind, percent: pct, qty: r.qty ?? 0, confirmed: r.confirmedQty,
        remaining, description: r.description, gauge: r.gauge, hours: r.runHours ?? 0, status: r.status, ko: r.ko, actualStart: act ? act.first : null, actualEnd: act ? act.last : null,
        manualSchedule: manualSched, manualMachine: Boolean(po && po.lockedMachine !== null), conflict: false, overrunsMonth: e > doc.params.planEnd
      });
    } else if (r.state === "COMPLETED") {
      const m = comp.actualMachine.get(r.poNumber) ?? r.lockedMachine;
      if (m !== undefined && m !== null && act) {
        jobs.push({
          poNumber: r.poNumber, machineNo: m, start: act.first, end: act.last, kind: "completed", percent: 1, qty: r.qty ?? 0, confirmed: r.confirmedQty,
          remaining: r.remainingQty ?? 0, description: r.description, gauge: r.gauge, hours: 0, status: r.status, ko: r.ko, actualStart: act.first, actualEnd: act.last,
          manualSchedule: false, manualMachine: false, conflict: false, overrunsMonth: false
        });
      }
    }
  }
  const perMachine = new Map<number, GanttJob[]>();
  jobs.forEach(j => { const a = perMachine.get(j.machineNo) ?? []; a.push(j); perMachine.set(j.machineNo, a); });
  perMachine.forEach((arr, machineNo) => {
    const active = arr.filter(j => j.kind !== "completed").sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    for (let i = 0; i < active.length; i++) {
      for (let k = i + 1; k < active.length; k++) {
        if (active[k].start <= active[i].end) {
          active[i].conflict = true; active[k].conflict = true;
          conflicts.push(`Machine ${machineNo}: PO ${active[i].poNumber} (${active[i].start} to ${active[i].end}) overlaps PO ${active[k].poNumber} (${active[k].start} to ${active[k].end}).`);
        }
      }
    }
    doc.downtime.filter(d => d.machineNo === machineNo).forEach(d => {
      active.forEach(j => {
        if (j.start <= d.end && j.end >= d.start) { j.conflict = true; conflicts.push(`Machine ${machineNo}: PO ${j.poNumber} is scheduled during downtime ${d.start} to ${d.end}${d.reason ? " (" + d.reason + ")" : ""}.`); }
      });
    });
  });
  return { jobs, unallocated: comp.final.orders.filter(r => r.state === "UNALLOCATED"), conflicts };
}

// ---- validation -----------------------------------------------------------------------------

export function validatePlan(doc: PlanDoc, comp: Computed): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  const P = doc.params;
  const active = doc.machines.filter(m => m.active);
  const add = (severity: ValidationIssue["severity"], sheet: string, field: string, message: string, row: number | null = null) => out.push({ severity, sheet, row, field, message });
  if (active.length !== P.expectedMachines) add("error", "Machines", "count", `Total machines found: ${active.length}; expected ${P.expectedMachines}.`);
  const g = (x: string) => active.filter(m => m.gauge === x).length;
  if (g("28G") !== P.expected28) add("error", "Machines", "28G", `28G machines: ${g("28G")}; expected ${P.expected28}.`);
  if (g("32G") !== P.expected32) add("error", "Machines", "32G", `32G machines: ${g("32G")}; expected ${P.expected32}.`);
  if (g("22G") !== P.expected22) add("error", "Machines", "22G", `22G machines: ${g("22G")}; expected ${P.expected22}.`);
  const nos = doc.machines.map(m => m.machineNo);
  if (new Set(nos).size !== nos.length) add("error", "Machines", "machine no", "Duplicate machine numbers in the machine master.");
  doc.machines.forEach(m => { if (m.gauge === "") add("error", "Machines", "gauge", `Machine ${m.machineNo} has no gauge.`); });
  const days = calendarWorkingDays(P);
  if (days !== P.defaultDays && !P.autoDays) add("info", "Parameters", "days", `The calendar has ${days} working days between plan start and end (after the weekly day off and ${(P.holidays ?? []).length} holiday(s)); available days per machine are set to ${P.defaultDays}. This is only a hint - change the days or the holidays on the Production Planning page if needed.`);
  for (const r of comp.final.orders) {
    const where = `PO ${r.poNumber}`;
    if (r.flags !== "") add("warning", "Orders", "data", `${where}: ${r.flags}`, r.line);
    if (r.state === "UNALLOCATED" && r.flags === "") add("warning", "Orders", "allocation", `${where}: could not be allocated to any machine.`, r.line);
    if (r.runHours !== null && r.state === "ALLOCATED") {
      const cap = Math.max(...active.filter(m => m.gauge === r.gauge).map(m => machineCapacity(P, m)));
      if (r.runHours > cap) add("warning", "Orders", "capacity", `${where}: needs ${r.runHours.toFixed(1)} h which exceeds one machine's capacity (${cap} h) - split required.`, r.line);
    }
  }
  comp.final.machineLoad.filter(m => m.flag === "OVERLOAD").forEach(m => add("warning", "Machine Load", "overload", `Machine ${m.machineNo} is overloaded (${(m.utilization * 100).toFixed(1)}%) - you can still proceed and add machine time or move orders afterwards.`));
  comp.final.orders.filter(r => r.finishesWithinMonth === "LATE").forEach(r => add("warning", "Allocation", "late", `PO ${r.poNumber} on machine ${r.machineNo} finishes ${r.endDate}, after the month end ${P.planEnd}.`, r.line));
  if (comp.unmatchedRolls.length) add("warning", "Production upload", "KnitOrder", `${comp.unmatchedRolls.length} production roll(s) could not be matched to a PO through PO->KO (their metres are not counted).`);
  if (comp.duplicateRollIds.length) add("warning", "Production upload", "RollID", `${comp.duplicateRollIds.length} duplicate roll ID(s): ${comp.duplicateRollIds.slice(0, 5).join(", ")}.`);
  if (comp.rateMissingGreiges.length) add("warning", "Production PDAY", "rate", `No rate found for greige(s): ${comp.rateMissingGreiges.slice(0, 8).join(", ")}${comp.rateMissingGreiges.length > 8 ? " ..." : ""}.`);
 const poSet = new Set(doc.orders.map(o => o.poNumber));
const prodPoMissing = new Map<string, { kos: Set<string>; mtrs: number; rolls: number }>();
comp.rolls.forEach(r => {
  if (r.poNumber !== "" && !poSet.has(r.poNumber)) {
    let entry = prodPoMissing.get(r.poNumber);
    if (!entry) {
      entry = { kos: new Set<string>(), mtrs: 0, rolls: 0 };
      prodPoMissing.set(r.poNumber, entry);
    }
    if (r.knitOrder) entry.kos.add(r.knitOrder);
    entry.mtrs += r.mtrs;
    entry.rolls += 1;
  }
});
if (prodPoMissing.size) {
  const items = Array.from(prodPoMissing.entries()).map(([po, info]) => {
    const koText = info.kos.size ? `KO ${Array.from(info.kos).join(", ")}` : "No KO";
    const mtrText = `${Math.round(info.mtrs).toLocaleString()} m`;
    return `${po} (${koText}, ${mtrText}, ${info.rolls} roll${info.rolls === 1 ? "" : "s"})`;
  });
  const preview = items.length <= 10 ? items.join(" · ") : `${items.slice(0, 10).join(" · ")} · +${items.length - 10} more`;
  add(
    "info",
    "Production upload",
    "PO / KO",
    `${prodPoMissing.size} PO(s) have production but are not in this month's order list: ${preview}`,
  );
}
  return out;
}


// ---- order management (new / updated / deleted orders) -----------------------------------------

export interface OrderPatch { poNumber?: string; ko?: string; materialCode?: string; description?: string; qty?: number | null }

/** Next sequential numeric PO number based on existing orders in the plan. */
export function nextPoNumber(doc: PlanDoc): string {
  let max = 200000000;
  for (const o of doc.orders) {
    const s = o.poNumber.trim();
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      if (Number.isSafeInteger(n) && n > max) max = n;
    }
  }
  return String(max + 1);
}

/** Next sequential numeric KO (Legacy) number based on existing PO -> KO mappings. */
export function nextKoNumber(doc: PlanDoc): string {
  let max = 10000;
  for (const r of doc.poKo ?? []) {
    const s = String(r.legacyNo ?? "").trim();
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      if (Number.isSafeInteger(n) && n > max) max = n;
    }
  }
  return String(max + 1);
}

export function addOrder(
  doc: PlanDoc,
  o: { poNumber: string; ko?: string; materialCode: string; description: string; qty: number },
  who: string
): { doc: PlanDoc; error: string; poNumber: string; ko: string } {
  const po = o.poNumber.trim() || nextPoNumber(doc);
  const ko = (o.ko ?? "").trim() || nextKoNumber(doc);
  if (doc.orders.some(x => x.poNumber === po)) return { doc, error: `PO ${po} already exists in this plan.`, poNumber: po, ko };
  if (!Number.isFinite(o.qty) || o.qty <= 0) return { doc, error: "Order quantity must be a number greater than zero.", poNumber: po, ko };
  if (o.description.trim() === "") return { doc, error: "Description is required (the gauge is read from it).", poNumber: po, ko };
  const next = cloneDoc(doc);
  next.orders.push({
    source: "manual",
    line: next.orders.reduce((m, x) => Math.max(m, x.line), 0) + 1,
    poNumber: po,
    materialCode: o.materialCode.trim(),
    description: o.description.trim(),
    qty: o.qty,
    priority: null,
    dueDate: null,
    lockedMachine: null,
    sortKeyOverride: null,
    schedStart: null,
    schedEnd: null
  });
  // Automatically register / update PO -> KO (Legacy) mapping in the plan
  next.poKo = (next.poKo ?? []).filter(r => r.poNumber !== po);
  next.poKo.push({ poNumber: po, legacyNo: ko });
  hist(next, who, { poNumber: po, action: "order_add", fromMachine: null, toMachine: null, detail: `Order added manually: ${o.qty} m (KO ${ko})` });
  return { doc: next, error: "", poNumber: po, ko };
}

export function updateOrder(doc: PlanDoc, poNumber: string, patch: OrderPatch, who: string): { doc: PlanDoc; error: string; poNumber: string; ko?: string } {
  const next = cloneDoc(doc);
  const o = next.orders.find(x => x.poNumber === poNumber);
  if (!o) return { doc, error: `PO ${poNumber} was not found.`, poNumber };
  const oldPo = o.poNumber;
  const changes: string[] = [];
  if (patch.poNumber !== undefined && patch.poNumber.trim() !== o.poNumber) {
    const np = patch.poNumber.trim();
    if (np === "") return { doc, error: "PO number cannot be empty.", poNumber: oldPo };
    if (next.orders.some(x => x.poNumber === np)) return { doc, error: `PO ${np} already exists in this plan.`, poNumber: oldPo };
    next.manualConfirmations.forEach(m => { if (m.poNumber === oldPo) m.poNumber = np; });
    next.poKo = (next.poKo ?? []).map(r => r.poNumber === oldPo ? { ...r, poNumber: np } : r);
    changes.push(`PO ${oldPo} -> ${np}`);
    o.poNumber = np;
  }
  let savedKo: string | undefined;
  if (patch.ko !== undefined) {
    const newKo = patch.ko.trim();
    const existing = (next.poKo ?? []).find(r => r.poNumber === o.poNumber)?.legacyNo ?? "";
    if (newKo !== existing) {
      next.poKo = (next.poKo ?? []).filter(r => r.poNumber !== o.poNumber);
      if (newKo !== "") {
        next.poKo.push({ poNumber: o.poNumber, legacyNo: newKo });
        savedKo = newKo;
      }
      changes.push(`KO ${existing || "-"} -> ${newKo || "-"}`);
    }
  }
  if (patch.description !== undefined && patch.description.trim() !== o.description) { o.description = patch.description.trim(); changes.push("description"); }
  if (patch.materialCode !== undefined && patch.materialCode.trim() !== o.materialCode) { o.materialCode = patch.materialCode.trim(); changes.push("material code"); }
  if (patch.qty !== undefined && patch.qty !== o.qty) {
    if (patch.qty !== null && (!Number.isFinite(patch.qty) || patch.qty <= 0)) return { doc, error: "Order quantity must be greater than zero.", poNumber: o.poNumber };
    changes.push(`qty ${o.qty ?? "-"} -> ${patch.qty ?? "-"}`);
    o.qty = patch.qty;
  }
  if (changes.length === 0) return { doc, error: "", poNumber: o.poNumber, ko: savedKo };
  hist(next, who, { poNumber: o.poNumber, action: "order_update", fromMachine: null, toMachine: null, detail: "Order edited: " + changes.join(", ") });
  return { doc: next, error: "", poNumber: o.poNumber, ko: savedKo };
}

export function deleteOrder(doc: PlanDoc, poNumber: string, who: string): PlanDoc {
  const next = cloneDoc(doc);
  next.orders = next.orders.filter(o => o.poNumber !== poNumber);
  next.manualConfirmations = next.manualConfirmations.filter(m => m.poNumber !== poNumber);
  const removedRecIds = new Set((next.productionRecords ?? []).filter(r => r.poNumber === poNumber).map(r => r.id));
  if (removedRecIds.size > 0) {
    next.productionRecords = (next.productionRecords ?? []).filter(r => r.poNumber !== poNumber);
    next.pendingRecordIds = (next.pendingRecordIds ?? []).filter(id => !removedRecIds.has(id));
  }
  hist(next, who, { poNumber, action: "order_delete", fromMachine: null, toMachine: null, detail: "Order deleted from the monthly plan" });
  return next;
}

export function addConfirmation(doc: PlanDoc, c: { poNumber: string; qty: number; prodDate: string | null; machineNo: number | null; note: string }, who: string): { doc: PlanDoc; error: string } {
  if (!doc.orders.some(o => o.poNumber === c.poNumber)) return { doc, error: `PO ${c.poNumber} is not in this plan.` };
  if (!Number.isFinite(c.qty) || c.qty <= 0) return { doc, error: "Produced quantity must be greater than zero." };
  const next = cloneDoc(doc);
  next.manualConfirmations.push({ id: newId(), poNumber: c.poNumber, qty: c.qty, prodDate: c.prodDate, machineNo: c.machineNo, note: c.note.trim(), createdBy: who, createdAt: new Date().toISOString() });
  hist(next, who, { poNumber: c.poNumber, action: "confirmation", fromMachine: null, toMachine: c.machineNo, detail: `Production confirmed: +${c.qty} m${c.prodDate ? " on " + c.prodDate : ""}` });
  return { doc: next, error: "" };
}

export function removeConfirmation(doc: PlanDoc, id: string, who: string): PlanDoc {
  const next = cloneDoc(doc);
  const m = next.manualConfirmations.find(x => x.id === id);
  next.manualConfirmations = next.manualConfirmations.filter(x => x.id !== id);
  if (m) hist(next, who, { poNumber: m.poNumber, action: "confirmation", fromMachine: null, toMachine: null, detail: `Manual confirmation of ${m.qty} m removed` });
  return next;
}

export interface UploadDiff {
  added: string[];
  updated: Array<{ po: string; changes: string }>;
  unchanged: number;
  absent: string[]; // in the plan but not in the file
  removed: string[]; // actually removed (only when removeAbsent)
  keptManual: string[];
}

/**
 * Merges an uploaded order list into the orders of an existing plan, matching by PO number. Re-uploading the same file therefore never
 * creates duplicates: existing orders are updated in place (keeping their database id, manual machine, priority ...), new POs are added,
 * and POs that are not in the file are kept - or removed when `removeAbsent` is true (orders typed by hand are always kept).
 */
export function mergeUploadedOrders(existing: PlanOrder[], uploaded: Array<{ materialCode: string; poNumber: string; description: string; qty: number | null }>, removeAbsent: boolean): { orders: PlanOrder[]; diff: UploadDiff } {
  const byPo = new Map<string, PlanOrder>();
  existing.forEach(o => byPo.set(o.poNumber, o));
  const diff: UploadDiff = { added: [], updated: [], unchanged: 0, absent: [], removed: [], keptManual: [] };
  const out: PlanOrder[] = [];
  const seen = new Set<string>();
  uploaded.forEach(u => {
    if (seen.has(u.poNumber)) return;
    seen.add(u.poNumber);
    const prev = byPo.get(u.poNumber);
    if (prev) {
      const ch: string[] = [];
      if (prev.qty !== u.qty) ch.push(`qty ${prev.qty ?? "-"} -> ${u.qty ?? "-"}`);
      if (prev.description !== u.description) ch.push("description");
      if (prev.materialCode !== u.materialCode && u.materialCode !== "") ch.push("material code");
      if (ch.length) diff.updated.push({ po: u.poNumber, changes: ch.join(", ") }); else diff.unchanged += 1;
      out.push({ ...prev, source: prev.source, line: out.length + 1, qty: u.qty, description: u.description, materialCode: u.materialCode !== "" ? u.materialCode : prev.materialCode });
    } else {
      diff.added.push(u.poNumber);
      out.push({ source: "upload", line: out.length + 1, poNumber: u.poNumber, materialCode: u.materialCode, description: u.description, qty: u.qty, priority: null, dueDate: null,
        lockedMachine: null, sortKeyOverride: null, schedStart: null, schedEnd: null });
    }
  });
  existing.forEach(o => {
    if (seen.has(o.poNumber)) return;
    if (o.source === "manual") { diff.keptManual.push(o.poNumber); out.push({ ...o, line: out.length + 1 }); return; }
    diff.absent.push(o.poNumber);
    if (removeAbsent) diff.removed.push(o.poNumber); else out.push({ ...o, line: out.length + 1 });
  });
  return { orders: out, diff };
}

/** Next free version number for a month, as the local (no-database) store needs it. The real database does the same inside save_plan_state. */
export function nextVersion(plans: Array<{ planMonth: string; version: number }>, planMonth: string): number {
  const m = planMonth.slice(0, 7);
  return plans.filter(p => p.planMonth.slice(0, 7) === m).reduce((mx, p) => Math.max(mx, p.version), 0) + 1;
}

/** A copy of the plan (with all current changes) that will be saved as the next version. The original version is untouched. */
export function cloneAsNewVersion(doc: PlanDoc, who: string): PlanDoc {
  const next = cloneDoc(doc);
  next.id = "";
  next.clientRequestId = newId();
  next.rowVersion = null;
  next.version = 0;
  next.status = "draft";
  next.title = "";
  next.uploads = [];
  next.orders = next.orders.map(o => ({ ...o, id: undefined }));
  // the production ledger and upload history belong to the plan: the copy gets its own rows (new ids) so they are saved with the new version
  const batchIds = new Map<string, string>();
  next.batches = next.batches.map(b => { const id = newId(); batchIds.set(b.id, id); return { ...b, id }; });
  next.productionRecords = next.productionRecords.map(r => ({ ...r, id: newId(), batchId: batchIds.get(r.batchId) ?? r.batchId }));
  next.pendingBatchIds = next.batches.map(b => b.id);
  next.pendingRecordIds = next.productionRecords.map(r => r.id);
  next.pendingHistory = [];
  hist(next, who, { poNumber: "*", action: "new_version", fromMachine: null, toMachine: null, detail: `New version created from version ${doc.version}` });
  return next;
}


// ---- machine working hours (24 h / 16 h) -----------------------------------------------------------

export interface HoursChangeResult { doc: PlanDoc; before: MachineLoadRowLite | null; after: MachineLoadRowLite | null; message: string; overloaded: boolean }
export interface MachineLoadRowLite { utilization: number; loadHours: number; capacityHours: number; flag: string; orders: number; excessHours: number }

/** Sets the operating hours of one machine (16, 24 or null = plan default) and returns the recalculated state of that machine. */
export function setMachineHours(doc: PlanDoc, machineNo: number, hours: 16 | 24 | null, who: string): HoursChangeResult {
  const lite = (c: Computed): MachineLoadRowLite | null => {
    const m = c.final.machineLoad.find(x => x.machineNo === machineNo);
    return m ? { utilization: m.utilization, loadHours: m.loadHours, capacityHours: m.capacityHours, flag: m.flag, orders: m.orders, excessHours: m.excessHours } : null;
  };
  const before = lite(computePlan(doc));
  const next = cloneDoc(doc);
  const m = next.machines.find(x => x.machineNo === machineNo);
  if (!m) return { doc, before, after: before, message: `Machine ${machineNo} does not exist.`, overloaded: false };
  const prev = m.workingHours;
  m.workingHours = hours;
  hist(next, who, { poNumber: "*", action: "machine_hours", fromMachine: machineNo, toMachine: machineNo,
    detail: `Machine ${machineNo} operating hours: ${prev ?? "default (" + doc.params.hoursPerDay + ")"} -> ${hours ?? "default (" + doc.params.hoursPerDay + ")"}` });
  const after = lite(computePlan(next));
  const overloaded = Boolean(after && after.flag === "OVERLOAD");
  const eff = hours ?? doc.params.hoursPerDay;
  const message = after
    ? `Machine ${machineNo} now runs ${eff} h/day: capacity ${after.capacityHours.toFixed(0)} h, load ${after.loadHours.toFixed(1)} h (${(after.utilization * 100).toFixed(1)}%).` +
      (overloaded ? ` It is OVERLOADED by ${after.excessHours.toFixed(1)} h - move orders to another machine or add working days.` : "")
    : "";
  return { doc: next, before, after, message, overloaded };
}


/** Takes the database-owned fields (id, row version, saved ledger ...) from `current` and the edits from `restored`. Used after an auto-save and by Undo. */
export function carryServerFields(restored: PlanDoc, current: PlanDoc): PlanDoc {
  return {
    ...restored, id: current.id, clientRequestId: current.clientRequestId, rowVersion: current.rowVersion, version: current.version, status: current.status,
    updatedAt: current.updatedAt, createdBy: current.createdBy, title: current.title, uploads: current.uploads, batches: current.batches,
    productionRecords: current.productionRecords, pendingBatchIds: current.pendingBatchIds, pendingRecordIds: current.pendingRecordIds
  };
}
