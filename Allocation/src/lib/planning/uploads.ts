// Pure logic of the three Excel upload features of Order Management / Production Upload:
//   1. machine allocation upload  (PO + Material Description + Machine No)
//   2. production quantity upload (PO + Production Qty, cumulative or daily)
//   3. PO -> KO mapping upload    (Legacy No. = KO, Production Ord. = PO)
// Each has a PREVIEW function (nothing is changed) and an APPLY function (returns the changed plan).
import type { Computed, PlanDoc, ProductionRecord, UploadBatch } from "./plan.ts";
import { checkMachineChange, newId } from "./plan.ts";
import { normKey } from "./derive.ts";

export const normDesc = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

function cloneForUpload(doc: PlanDoc): PlanDoc {
  return {
    ...doc, orders: doc.orders.map(o => ({ ...o })), pendingHistory: doc.pendingHistory.slice(), productionRecords: (doc.productionRecords ?? []).slice(),
    batches: (doc.batches ?? []).slice(), pendingBatchIds: (doc.pendingBatchIds ?? []).slice(), pendingRecordIds: (doc.pendingRecordIds ?? []).slice(), poKo: doc.poKo.slice()
  };
}

export function makeBatch(b: { kind: UploadBatch["kind"]; mode?: "cumulative" | "daily" | null; productionDate?: string | null; fileName: string; fileHash: string; rowsTotal: number; rowsApplied: number; rowsSkipped: number; summary: Record<string, number | string>; who: string }): UploadBatch {
  return {
    id: newId(), kind: b.kind, mode: b.mode ?? null, productionDate: b.productionDate ?? null, fileName: b.fileName, fileHash: b.fileHash, rowsTotal: b.rowsTotal,
    rowsApplied: b.rowsApplied, rowsSkipped: b.rowsSkipped, summary: b.summary, createdBy: b.who, createdAt: new Date().toISOString()
  };
}

export function attachBatch(doc: PlanDoc, batch: UploadBatch): PlanDoc {
  const next = cloneForUpload(doc);
  next.batches.push(batch);
  next.pendingBatchIds.push(batch.id);
  return next;
}

// ------------------------------------------------------------------------------------------------
// 1. Machine allocation upload
// ------------------------------------------------------------------------------------------------

export interface AllocRow { rowNo: number; po: string; description: string; machine: string }
export type AllocStatus = "update" | "unchanged" | "unmatched_po" | "description_mismatch" | "invalid_machine" | "duplicate" | "conflict" | "completed" | "invalid_row";
export interface AllocItem extends AllocRow {
  status: AllocStatus;
  machineNo: number | null;
  currentMachine: number | null;
  orderDescription: string;
  message: string;
}
export interface AllocPreview {
  items: AllocItem[];
  counts: Record<AllocStatus, number>;
  total: number;
}

/** "1104" / 1104 / "KM-1104" -> 1104 when that machine exists, otherwise null. */
export function parseMachineNo(v: string | number, machineNos: number[]): number | null {
  if (typeof v === "number") return machineNos.indexOf(v) >= 0 ? v : null;
  const digits = String(v).replace(/\D/g, "");
  if (digits === "") return null;
  const n = Number(digits);
  return machineNos.indexOf(n) >= 0 ? n : null;
}

export function previewMachineAllocation(doc: PlanDoc, comp: Computed, rows: AllocRow[], opts: { ignoreDescription: boolean }): AllocPreview {
  const machineNos = doc.machines.map(m => m.machineNo);
  const byPo = new Map<string, typeof comp.final.orders[number]>();
  comp.final.orders.forEach(o => byPo.set(o.poNumber, o));
  const lockBy = new Map<string, number | null>();
  doc.orders.forEach(o => lockBy.set(o.poNumber, o.lockedMachine));

  // group rows by PO to find duplicates and conflicting machines
  const groups = new Map<string, AllocRow[]>();
  rows.forEach(r => { if (r.po !== "") { const g = groups.get(r.po) ?? []; g.push(r); groups.set(r.po, g); } });
  const counts: Record<AllocStatus, number> = { update: 0, unchanged: 0, unmatched_po: 0, description_mismatch: 0, invalid_machine: 0, duplicate: 0, conflict: 0, completed: 0, invalid_row: 0 };
  const items: AllocItem[] = [];
  const firstSeen = new Set<string>();
  for (const r of rows) {
    const base = { ...r, machineNo: null as number | null, currentMachine: null as number | null, orderDescription: "" };
    const push = (status: AllocStatus, message: string, extra?: Partial<AllocItem>) => { counts[status] += 1; items.push({ ...base, ...extra, status, message }); };
    if (r.po === "") { push("invalid_row", "PO number is missing."); continue; }
    const grp = groups.get(r.po) ?? [];
    const machines = new Set(grp.map(x => String(parseMachineNo(x.machine, machineNos) ?? "?" + x.machine.trim())));
    if (grp.length > 1 && machines.size > 1) { push("conflict", `PO ${r.po} appears ${grp.length} times with different machines (${Array.from(machines).join(", ")}). Fix the file - no row of this PO is applied.`); continue; }
    if (grp.length > 1 && firstSeen.has(r.po)) { push("duplicate", `Duplicate of an earlier row for PO ${r.po} (same machine) - ignored.`); continue; }
    firstSeen.add(r.po);
    const o = byPo.get(r.po);
    if (!o) { push("unmatched_po", `PO ${r.po} does not exist in this plan. Machine allocation uploads never create orders.`); continue; }
    const withOrder = { orderDescription: o.description, currentMachine: o.state === "ALLOCATED" ? o.machineNo : null };
    if (!opts.ignoreDescription && normDesc(o.description) !== normDesc(r.description)) {
      push("description_mismatch", `Material description does not match the order (order: "${o.description}").`, withOrder); continue;
    }
    if (r.machine.trim() === "") { push("invalid_machine", "Machine No is empty.", withOrder); continue; }
    const mno = parseMachineNo(r.machine, machineNos);
    if (mno === null) { push("invalid_machine", `Machine "${r.machine}" is not a machine of this plan.`, withOrder); continue; }
    if (o.status === "Completed") { push("completed", `PO ${r.po} is completed - it is released from its machine and cannot be moved.`, { ...withOrder, machineNo: mno }); continue; }
    const chk = checkMachineChange(doc, o, mno);
    if (!chk.ok) { push("invalid_machine", chk.message, { ...withOrder, machineNo: mno }); continue; }
    const same = o.state === "ALLOCATED" && o.machineNo === mno && lockBy.get(r.po) === mno;
    if (same) push("unchanged", `Already assigned to machine ${mno}.`, { ...withOrder, machineNo: mno });
    else push("update", withOrder.currentMachine === null ? `Will be assigned to machine ${mno}.` : withOrder.currentMachine === mno ? `Already on machine ${mno} - will be locked there.` : `Machine ${withOrder.currentMachine} -> ${mno}.`, { ...withOrder, machineNo: mno });
  }
  return { items, counts, total: rows.length };
}

export function applyMachineAllocation(doc: PlanDoc, items: AllocItem[], who: string): PlanDoc {
  const next = cloneForUpload(doc);
  for (const it of items) {
    if (it.status !== "update" || it.machineNo === null) continue;
    const o = next.orders.find(x => x.poNumber === it.po);
    if (!o) continue;
    o.lockedMachine = it.machineNo; // exactly what choosing a machine in the Action column does; no other order field is touched
    next.pendingHistory.push({ id: newId(), at: new Date().toISOString(), by: who, poNumber: it.po, action: "machine_upload", fromMachine: it.currentMachine, toMachine: it.machineNo,
      detail: `Machine allocation upload: ${it.currentMachine ?? "none"} -> ${it.machineNo}` });
  }
  return next;
}

// ------------------------------------------------------------------------------------------------
// 2. Production quantity upload
// ------------------------------------------------------------------------------------------------

export type ProductionMode = "cumulative" | "daily";
export interface ProdRow { rowNo: number; po: string; qty: unknown }
export type ProdStatus = "apply" | "flagged_over" | "mode_conflict" | "unmatched_po" | "invalid_qty" | "duplicate" | "invalid_row";
export interface ProdItem {
  rowNo: number;
  po: string;
  qtyText: string;
  qty: number | null;
  status: ProdStatus;
  orderQty: number | null;
  before: number;
  after: number;
  message: string;
  warning: string;
}
export interface ProdOptions { mode: ProductionMode; sumDuplicates: boolean; includeFlagged: boolean; allowModeSwitch: boolean }
export interface ProdPreview { items: ProdItem[]; counts: Record<ProdStatus, number>; total: number; willApply: number }

export function parseQty(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.replace(/[,\s]/g, "");
    if (s === "" || !/^-?\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
  }
  return null;
}

export function previewProduction(doc: PlanDoc, comp: Computed, rows: ProdRow[], o: ProdOptions): ProdPreview {
  const byPo = new Map<string, typeof comp.final.orders[number]>();
  comp.final.orders.forEach(r => byPo.set(r.poNumber, r));
  const groups = new Map<string, ProdRow[]>();
  rows.forEach(r => { if (r.po !== "") { const g = groups.get(r.po) ?? []; g.push(r); groups.set(r.po, g); } });
  const prevModes = new Map<string, Set<string>>();
  (doc.productionRecords ?? []).forEach(r => { const s = prevModes.get(r.poNumber) ?? new Set<string>(); s.add(r.mode); prevModes.set(r.poNumber, s); });
  const counts: Record<ProdStatus, number> = { apply: 0, flagged_over: 0, mode_conflict: 0, unmatched_po: 0, invalid_qty: 0, duplicate: 0, invalid_row: 0 };
  const items: ProdItem[] = [];
  const done = new Set<string>();
  for (const r of rows) {
    const qtyText = r.qty === null || r.qty === undefined ? "" : String(r.qty);
    const q = parseQty(r.qty);
    const base: ProdItem = { rowNo: r.rowNo, po: r.po, qtyText, qty: q, status: "apply", orderQty: null, before: 0, after: 0, message: "", warning: "" };
    const push = (status: ProdStatus, message: string, extra?: Partial<ProdItem>) => { counts[status] += 1; items.push({ ...base, ...extra, status, message }); };
    if (r.po === "") { push("invalid_row", "PO number is missing."); continue; }
    if (q === null) { push("invalid_qty", `Production quantity "${qtyText}" is not a number.`); continue; }
    if (q < 0) { push("invalid_qty", `Production quantity ${q} is negative.`); continue; }
    const grp = groups.get(r.po) ?? [];
    let qty = q;
    if (grp.length > 1) {
      const qs = grp.map(x => parseQty(x.qty));
      const allSame = qs.every(x => x === qs[0]);
      if (o.mode === "daily" && o.sumDuplicates) {
        if (done.has(r.po)) { push("duplicate", `Merged into the first row of PO ${r.po} (quantities are summed).`); continue; }
        qty = qs.reduce<number>((s, x) => s + (x ?? 0), 0);
      } else if (o.mode === "cumulative" && allSame) {
        if (done.has(r.po)) { push("duplicate", `Same value repeated for PO ${r.po} - ignored.`); continue; }
      } else {
        push("duplicate", `PO ${r.po} appears ${grp.length} times${allSame ? "" : " with different quantities"}. Remove the duplicates${o.mode === "daily" ? " or tick \"sum duplicate rows\"" : ""} - this row is not applied.`);
        continue;
      }
    }
    done.add(r.po);
    const ord = byPo.get(r.po);
    if (!ord) { push("unmatched_po", `PO ${r.po} is not an order of this plan.`, { qty }); continue; }
    const before = ord.confirmedQty;
    const after = o.mode === "cumulative" ? qty : before + qty;
    const extra: Partial<ProdItem> = { qty, orderQty: ord.qty, before, after };
    const warn: string[] = [];
    if (o.mode === "cumulative" && qty < before) warn.push(`Cumulative total ${Math.round(qty)} is LOWER than the current produced ${Math.round(before)}.`);
    extra.warning = warn.join(" ");
    const modes = prevModes.get(r.po);
    if (modes && Array.from(modes).some(m => m !== o.mode) && !o.allowModeSwitch) {
      push("mode_conflict", `PO ${r.po} already has ${Array.from(modes).join("/")} uploads; mixing with ${o.mode} would change how its total is built. Tick "allow switching" to apply anyway.`, extra); continue;
    }
    if (ord.qty !== null && after > ord.qty) {
      if (!o.includeFlagged) { push("flagged_over", `Produced would be ${Math.round(after)} m, more than the order quantity ${Math.round(ord.qty)} m - held for review.`, extra); continue; }
      extra.warning = (extra.warning ? extra.warning + " " : "") + `Exceeds the order quantity (${Math.round(after)} > ${Math.round(ord.qty)}).`;
    }
    push("apply", o.mode === "cumulative" ? `Produced ${Math.round(before)} -> ${Math.round(after)} (replaced).` : `Produced ${Math.round(before)} + ${Math.round(qty)} = ${Math.round(after)}.`, extra);
  }
  return { items, counts, total: rows.length, willApply: counts.apply };
}

/** Same file + same mode + same production date was already processed in this plan. */
export function findDuplicateProductionBatch(doc: PlanDoc, hash: string, mode: ProductionMode, date: string): UploadBatch | null {
  return (doc.batches ?? []).find(b => b.kind === "production_qty" && b.fileHash === hash && b.mode === mode && b.productionDate === date) ?? null;
}

export function applyProductionUpload(doc: PlanDoc, items: ProdItem[], meta: { mode: ProductionMode; date: string; fileName: string; fileHash: string; totalRows: number }, who: string): { doc: PlanDoc; applied: number } {
  const next = cloneForUpload(doc);
  const use = items.filter(i => i.status === "apply" && i.qty !== null);
  const flaggedKept = (i: ProdItem) => i.orderQty !== null && i.after > i.orderQty;
  const batch = makeBatch({ kind: "production_qty", mode: meta.mode, productionDate: meta.date, fileName: meta.fileName, fileHash: meta.fileHash, rowsTotal: meta.totalRows, rowsApplied: use.length,
    rowsSkipped: meta.totalRows - use.length, who, summary: { mode: meta.mode, applied: use.length, producedAdded: Math.round(use.reduce((s, i) => s + (i.after - i.before), 0)) } });
  next.batches.push(batch);
  next.pendingBatchIds.push(batch.id);
  const now = new Date().toISOString();
  use.forEach(i => {
    const rec: ProductionRecord = { id: newId(), batchId: batch.id, poNumber: i.po, mode: meta.mode, qty: i.qty as number, producedBefore: i.before, producedAfter: i.after, flagged: flaggedKept(i), productionDate: meta.date, createdAt: now };
    next.productionRecords.push(rec);
    next.pendingRecordIds.push(rec.id);
  });
  next.pendingHistory.push({ id: newId(), at: now, by: who, poNumber: "*", action: "production_upload", fromMachine: null, toMachine: null,
    detail: `Production upload (${meta.mode}, ${meta.date}): ${use.length} of ${meta.totalRows} rows applied from ${meta.fileName}` });
  return { doc: next, applied: use.length };
}

// ------------------------------------------------------------------------------------------------
// 3. PO -> KO mapping upload
// ------------------------------------------------------------------------------------------------

export interface KoRow { rowNo: number; ko: string; po: string }
export type KoStatus = "new" | "updated" | "unchanged" | "duplicate" | "conflict" | "invalid_row";
export interface KoItem extends KoRow { status: KoStatus; inPlan: boolean; previousKo: string; message: string }
export interface KoPreview { items: KoItem[]; counts: Record<KoStatus, number>; total: number; unmatched: number; sharedKo: number }

export function previewPoKo(doc: PlanDoc, rows: KoRow[]): KoPreview {
  const current = new Map<string, string>();
  doc.poKo.forEach(r => { if (!current.has(r.poNumber)) current.set(r.poNumber, r.legacyNo); });
  const inPlan = new Set(doc.orders.map(o => o.poNumber));
  const groups = new Map<string, KoRow[]>();
  rows.forEach(r => { if (r.po !== "" && r.ko !== "") { const g = groups.get(r.po) ?? []; g.push(r); groups.set(r.po, g); } });
  const counts: Record<KoStatus, number> = { new: 0, updated: 0, unchanged: 0, duplicate: 0, conflict: 0, invalid_row: 0 };
  const items: KoItem[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const push = (status: KoStatus, message: string, previousKo = "") => { counts[status] += 1; items.push({ ...r, status, inPlan: inPlan.has(r.po), previousKo, message }); };
    if (r.po === "" || r.ko === "") { push("invalid_row", r.po === "" ? "Production Ord. (PO) is missing." : "Legacy No. (KO) is missing."); continue; }
    const grp = groups.get(r.po) ?? [];
    if (grp.length > 1 && new Set(grp.map(x => x.ko)).size > 1) { push("conflict", `PO ${r.po} is listed with different KO numbers (${Array.from(new Set(grp.map(x => x.ko))).join(", ")}). No row of this PO is applied.`); continue; }
    if (seen.has(r.po)) { push("duplicate", `PO ${r.po} is repeated with the same KO - ignored.`); continue; }
    seen.add(r.po);
    const prev = current.get(r.po);
    if (prev === undefined) push("new", `PO ${r.po} -> KO ${r.ko} (new mapping).`);
    else if (prev !== r.ko) push("updated", `KO ${prev} -> ${r.ko}.`, prev);
    else push("unchanged", "Mapping already stored.", prev);
  }
  const usable = items.filter(i => i.status === "new" || i.status === "updated" || i.status === "unchanged");
  const koCount = new Map<string, number>();
  usable.forEach(i => koCount.set(i.ko, (koCount.get(i.ko) ?? 0) + 1));
  const shared = Array.from(koCount.values()).filter(n => n > 1).length;
  return { items, counts, total: rows.length, unmatched: usable.filter(i => !i.inPlan).length, sharedKo: shared };
}

/** Rows to send to the database and the merged mapping for the plan. `saveUnmatched` keeps mappings of POs that are not (yet) in the plan. */
export function applyPoKo(doc: PlanDoc, items: KoItem[], saveUnmatched: boolean): { doc: PlanDoc; rows: Array<{ po_number: string; ko_number: string }>; applied: number } {
  const next = cloneForUpload(doc);
  const use = items.filter(i => (i.status === "new" || i.status === "updated") && (saveUnmatched || i.inPlan));
  const changed = new Set(use.map(i => i.po));
  next.poKo = next.poKo.filter(r => !changed.has(r.poNumber));
  use.forEach(i => next.poKo.push({ legacyNo: i.ko, poNumber: i.po }));
  return { doc: next, rows: use.map(i => ({ po_number: i.po, ko_number: i.ko })), applied: use.length };
}

export { normKey };
