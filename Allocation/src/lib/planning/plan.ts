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
  action: "auto" | "manual_change" | "reset" | "undo" | "schedule" | "reorder" | "upload" | "confirm" | "params";
  fromMachine: number | null;
  toMachine: number | null;
  detail: string;
}

export interface PlanDoc {
  id: string; // "" until first saved
  planMonth: string; // YYYY-MM-01
  title: string;
  status: PlanStatus;
  version: number;
  params: PlanParams;
  settings: PlanSettings;
  machines: MachineDef[];
  orders: PlanOrder[];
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
  return spec.map(([no, g], i) => ({ machineNo: no, group: g, gauge: gaugeOf(g), bar: barOf(g), availDays: null, efficiency: null, active: true, sortOrder: i + 1 }));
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
    id: "", planMonth: monthStartIso(monthIso), title: "", status: "draft", version: 1, params: defaultParams(monthIso),
    settings: { lockProducedToActualMachine: true }, machines: machines.map(m => ({ ...m })), orders: [], rates: [], poKo: [], rolls: [],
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
}

export function buildInputs(doc: PlanDoc, withManual: boolean): { inputs: OrderInput[]; rolls: RollRow[]; confirmed: Map<string, number>; actualMachine: Map<string, number> } {
  const rateMap = buildRateMap(doc.rates);
  const poKo = buildPoKoMap(doc.poKo);
  const rolls = resolveRolls(doc.rolls, poKo);
  const confirmed = confirmedByPo(rolls);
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
  return { final, auto, inputs: fin.inputs, rolls: fin.rolls, confirmed: fin.confirmed, actualMachine: fin.actualMachine, unmatchedRolls: unmatched, duplicateRollIds: dups, rateMissingGreiges: missing };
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
    ...doc, orders: doc.orders.map(o => ({ ...o })), pendingHistory: doc.pendingHistory.slice(), downtime: doc.downtime.slice(),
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
  for (const r of comp.final.orders) {
    const po = byPo.get(r.poNumber);
    const pct = r.qty && r.qty > 0 ? Math.min(1, r.confirmedQty / r.qty) : 0;
    if (r.state === "ALLOCATED" && r.machineNo !== null && r.startDate && r.endDate) {
      const s = po?.schedStart ?? r.startDate;
      const e = po?.schedEnd ?? r.endDate;
      const manualSched = Boolean(po && (po.schedStart || po.schedEnd));
      let kind: BarKind = r.status === "In progress" ? "progress" : "planned";
      const over = e > doc.params.planEnd;
      if (over || (e < today && r.status !== "Completed")) kind = "delayed";
      jobs.push({
        poNumber: r.poNumber, machineNo: r.machineNo, start: s <= e ? s : e, end: s <= e ? e : s, kind, percent: pct, qty: r.qty ?? 0, confirmed: r.confirmedQty,
        remaining: r.remainingQty ?? 0, description: r.description, gauge: r.gauge, hours: r.runHours ?? 0, manualSchedule: manualSched,
        manualMachine: Boolean(po && po.lockedMachine !== null), conflict: false, overrunsMonth: over
      });
    } else if (r.state === "COMPLETED") {
      const m = comp.actualMachine.get(r.poNumber) ?? r.lockedMachine;
      const d = rollDates.get(r.poNumber);
      if (m !== undefined && m !== null && d) {
        jobs.push({
          poNumber: r.poNumber, machineNo: m, start: d.first, end: d.last, kind: "completed", percent: 1, qty: r.qty ?? 0, confirmed: r.confirmedQty,
          remaining: r.remainingQty ?? 0, description: r.description, gauge: r.gauge, hours: 0, manualSchedule: false, manualMachine: false, conflict: false, overrunsMonth: false
        });
      }
    }
  }
  // conflicts: overlapping jobs on one machine (only possible with manual schedule overrides) and downtime overlaps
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
  const prodPoMissing = new Set<string>();
  comp.rolls.forEach(r => { if (r.poNumber !== "" && !poSet.has(r.poNumber)) prodPoMissing.add(r.poNumber); });
  if (prodPoMissing.size) add("info", "Production upload", "PO", `${prodPoMissing.size} PO(s) have production but are not in this month's order list.`);
  return out;
}
