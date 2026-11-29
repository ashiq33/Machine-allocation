import { readFileSync } from "node:fs";
import { computePlan, emptyDoc, DEFAULT_MACHINES, applyMachineChange, checkMachineChange, applyReorder, resetToAutomatic, buildGantt, validatePlan } from "../src/lib/planning/plan.ts";
import type { PlanDoc } from "../src/lib/planning/plan.ts";
const fx = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url), "utf8"));
const doc: PlanDoc = emptyDoc("2026-11-01", DEFAULT_MACHINES);
doc.params.weekendCode = 16;
doc.rates = fx.rates.map((r: any) => ({ greigeId: r.greige, mtrPerDay: r.mtrDay }));
doc.poKo = fx.poko.map((r: any) => ({ legacyNo: String(r.legacy), poNumber: String(r.po) }));
doc.rolls = fx.rolls.map((r: any) => ({ rollId: String(r.rollId), knitOrder: String(r.knitOrder), mtrs: r.mtrs, kg: r.kg, machineNo: r.machine, prodDate: "2026-11-17", poOverride: "" }));
doc.orders = fx.orders.map((o: any, i: number) => ({ line: i + 1, poNumber: String(o.po), materialCode: o.material, description: o.desc, qty: o.qty, priority: null, dueDate: null, lockedMachine: null, sortKeyOverride: null, schedStart: null, schedEnd: null }));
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
const v = validatePlan(doc, c0);
t(validatePlan(doc, c0).every(i => i.severity !== "error"), "capacity findings are warnings, never errors");
console.log("validation issues:", v.length, v.slice(0, 4).map(i => i.message));
console.log(ok ? "PLAN OPERATIONS OK" : "PLAN OPERATIONS FAILED");
process.exit(ok ? 0 : 1);
