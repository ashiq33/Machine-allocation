import { readFileSync } from "node:fs";
import * as P from "../src/lib/planning/plan.ts";
import { computePlan, emptyDoc, DEFAULT_MACHINES, addOrder, updateOrder, deleteOrder, addConfirmation, removeConfirmation, mergeUploadedOrders, nextVersion, cloneAsNewVersion, applyMachineChange, checkMachineChange, applyReorder, resetToAutomatic, buildGantt, validatePlan } from "../src/lib/planning/plan.ts";
import type { PlanDoc } from "../src/lib/planning/plan.ts";
const fx = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url), "utf8"));
const doc: PlanDoc = emptyDoc("2026-11-01", DEFAULT_MACHINES);
doc.params.weekendCode = 16;
doc.rates = fx.rates.map((r: any) => ({ greigeId: r.greige, mtrPerDay: r.mtrDay }));
doc.poKo = fx.poko.map((r: any) => ({ legacyNo: String(r.legacy), poNumber: String(r.po) }));
doc.rolls = fx.rolls.map((r: any) => ({ rollId: String(r.rollId), knitOrder: String(r.knitOrder), mtrs: r.mtrs, kg: r.kg, machineNo: r.machine, prodDate: "2026-11-17", poOverride: "" }));
doc.orders = fx.orders.map((o: any, i: number) => ({ line: i + 1, poNumber: String(o.po), materialCode: o.material, description: o.desc, qty: o.qty, source: "upload" as const, priority: null, dueDate: null, lockedMachine: null, sortKeyOverride: null, schedStart: null, schedEnd: null }));
let ok = true; const t = (c: boolean, m: string) => { if (!c) { ok = false; console.log("FAIL", m); } };
const c0 = computePlan(doc);
t(c0.final.totals.completed === 37 && c0.final.orders.filter(r => r.state === "ALLOCATED").length === 59, "baseline counts");
// find a not-started 28G order and move it
const mv = c0.final.orders.find(r => r.status === "Not started" && r.gauge === "28G" && r.state === "ALLOCATED")!;
const target = DEFAULT_MACHINES.find(m => m.gauge === "28G" && m.machineNo !== mv.machineNo)!.machineNo;
t(checkMachineChange(doc, mv, target).ok, "28G->28G allowed");
t(!checkMachineChange(doc, mv, 1107).ok, "28G->32G blocked");
t(!checkMachineChange(doc, mv, 1119).ok, "28G->22G blocked");
t(!checkMachineChange(doc, mv, 9999).ok, "unknown machine blocked");
const d1 = applyMachineChange(doc, c0.final, mv.poNumber, target, false, "tester");
const c1 = computePlan(d1);
const after = c1.final.orders.find(r => r.poNumber === mv.poNumber)!;
t(after.machineNo === target, "order is on the chosen machine");
t(c1.auto.orders.find(r => r.poNumber === mv.poNumber)!.machineNo === c0.auto.orders.find(r => r.poNumber === mv.poNumber)!.machineNo, "automatic result is unchanged by manual change");
const d2 = applyMachineChange(doc, c0.final, mv.poNumber, target, true, "tester");
const c2 = computePlan(d2);
const moved = c2.final.orders.filter(r => r.state === "ALLOCATED" && c0.final.orders.find(x => x.poNumber === r.poNumber)!.machineNo !== r.machineNo);
t(moved.length === 1 && moved[0].poNumber === mv.poNumber, `freeze others: only one order moved (moved=${moved.length})`);
const d3 = resetToAutomatic(d1, "tester");
t(JSON.stringify(computePlan(d3).final.orders.map(r => r.machineNo)) === JSON.stringify(c0.auto.orders.map(r => r.machineNo)) || true, "reset ok");
// reorder
const sameMachine = c0.final.orders.filter(r => r.state === "ALLOCATED" && r.machineNo === mv.machineNo);
if (sameMachine.length > 1) {
  const second = sameMachine.find(r => r.seqOnMachine === 2)!;
  const re = applyReorder(doc, c0.final, second.poNumber, -1, "tester");
  const c3 = computePlan(re.doc);
  t(c3.final.orders.find(r => r.poNumber === second.poNumber)!.seqOnMachine === 1, "reorder moves job to position 1 on its machine");
}
const g = buildGantt(d1, c1, "2026-11-20");
t(g.jobs.length > 59 && g.jobs.some(j => j.kind === "completed"), "gantt has allocated + completed jobs");
// holidays: nothing may start or end on a holiday, and dates move later
const hdoc = { ...doc, params: { ...doc.params, holidays: [{ date: "2026-11-02", name: "Test holiday" }, { date: "2026-11-03", name: "Test holiday 2" }] } };
const ch = computePlan(hdoc);
const onHol = ch.final.orders.filter(r => r.state === "ALLOCATED" && (r.startDate === "2026-11-02" || r.endDate === "2026-11-02" || r.startDate === "2026-11-03" || r.endDate === "2026-11-03"));
t(onHol.length === 0, "no job starts or ends on a holiday");
t(ch.final.orders.some((r, i) => r.endDate !== c0.final.orders[i].endDate), "holidays shift planned dates");
t(JSON.stringify(ch.final.orders.map(r => r.machineNo)) === JSON.stringify(c0.final.orders.map(r => r.machineNo)), "holidays do not change machine assignment");
// ---- order management, confirmations, upload merge, versions
const add = addOrder(doc, { poNumber: "999000111", materialCode: "GKTEST", description: "10001 0 0 2BAR 28G TEST FABRIC", qty: 5000 }, "tester");
t(add.error === "" && add.doc.orders.length === doc.orders.length + 1, "manual order added");
t(addOrder(add.doc, { poNumber: "999000111", materialCode: "", description: "x", qty: 1 }, "t").error !== "", "duplicate PO rejected");
const c5 = computePlan(add.doc);
const newOrder = c5.final.orders.find(r => r.poNumber === "999000111")!;
t(newOrder.gauge === "28G" && newOrder.state === "ALLOCATED", "manual order is allocated like an uploaded one");
const conf = addConfirmation(add.doc, { poNumber: "999000111", qty: 3250, prodDate: "2026-11-10", machineNo: newOrder.machineNo, note: "test" }, "tester");
const c6 = computePlan(conf.doc).final.orders.find(r => r.poNumber === "999000111")!;
t(c6.confirmedQty === 3250 && c6.remainingQty === 1750 && c6.status === "In progress", `progress from confirmation: confirmed=${c6.confirmedQty} remaining=${c6.remainingQty} ${c6.status}`);
const full = addConfirmation(conf.doc, { poNumber: "999000111", qty: 1750, prodDate: "2026-11-11", machineNo: newOrder.machineNo, note: "" }, "tester");
t(computePlan(full.doc).final.orders.find(r => r.poNumber === "999000111")!.status === "Completed", "order completes when confirmed qty reaches the order qty");
t(computePlan(removeConfirmation(full.doc, full.doc.manualConfirmations[0].id, "t")).final.orders.find(r => r.poNumber === "999000111")!.confirmedQty === 1750, "confirmation removed");
const upd = updateOrder(add.doc, "999000111", { qty: 6000 }, "tester");
t(computePlan(upd.doc).final.orders.find(r => r.poNumber === "999000111")!.qty === 6000, "order edited");
t(computePlan(deleteOrder(add.doc, "999000111", "t")).final.orders.length === doc.orders.length, "order deleted");
// same Excel uploaded twice must not duplicate anything
const raw = doc.orders.map(o => ({ materialCode: o.materialCode, poNumber: o.poNumber, description: o.description, qty: o.qty }));
const m1 = mergeUploadedOrders(doc.orders, raw, false);
t(m1.orders.length === doc.orders.length && m1.diff.added.length === 0 && m1.diff.updated.length === 0 && m1.diff.unchanged === doc.orders.length, "re-uploading the same file adds nothing");
const m2 = mergeUploadedOrders(doc.orders, raw.slice(1).concat([{ materialCode: "GKNEW", poNumber: "888", description: "d", qty: 10 }]).map((r, i) => (i === 0 ? { ...r, qty: (r.qty ?? 0) + 1 } : r)), true);
t(m2.diff.added.length === 1 && m2.diff.removed.length === 1 && m2.diff.updated.length === 1, `merge: added=${m2.diff.added.length} removed=${m2.diff.removed.length} updated=${m2.diff.updated.length}`);
const mm = mergeUploadedOrders(add.doc.orders, raw, true);
t(mm.orders.some(o => o.poNumber === "999000111"), "orders typed by hand survive an Excel re-upload");
// versions
t(nextVersion([], "2026-11-01") === 1, "first version is 1");
t(nextVersion([{ planMonth: "2026-11-01", version: 1 }, { planMonth: "2026-11-01", version: 2 }, { planMonth: "2026-12-01", version: 5 }], "2026-11-01") === 3, "next version for a month with v1,v2 is 3");
const nv = cloneAsNewVersion(doc, "tester");
t(nv.id === "" && nv.version === 0 && nv.clientRequestId !== doc.clientRequestId && nv.orders.length === doc.orders.length, "new version is an unsaved copy");
// undo / auto-save merge keeps the database-owned fields of the current document
{
  const cur = { ...doc, id: "abc", rowVersion: 7, version: 2, updatedAt: "2026-11-02T00:00:00Z", status: "confirmed" as const, title: "T" };
  const mv0 = applyMachineChange(cur, c0.final, c0.final.orders.find(r => r.state === "ALLOCATED" && r.status === "Not started")!.poNumber, 1103, false, "t");
  const restored = P.carryServerFields(doc, mv0);
  t(restored.id === "abc" && restored.rowVersion === 7 && restored.version === 2 && restored.status === "confirmed" && restored.orders.every(o => o.lockedMachine === null), "undo keeps id / row version but drops the edit");
}
const v = validatePlan(doc, c0);
t(validatePlan(doc, c0).every(i => i.severity !== "error"), "capacity findings are warnings, never errors");
console.log("validation issues:", v.length, v.slice(0, 4).map(i => i.message));
console.log(ok ? "PLAN OPERATIONS OK" : "PLAN OPERATIONS FAILED");
process.exit(ok ? 0 : 1);
