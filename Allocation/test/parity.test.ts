// Parity test: run the TypeScript engine on the exact inputs of the user's workbook and
// compare every output with the values Excel calculated. Run: node --experimental-strip-types test/parity.test.ts
import { readFileSync } from "node:fs";
import { runAllocation } from "../src/lib/planning/engine.ts";
import { dominantMachineByPo, barGaugeFromDescription, greigeFromDescription, buildRateMap, buildPoKoMap, resolveRolls, confirmedByPo, dayRequiredText } from "../src/lib/planning/derive.ts";
import type { MachineDef, OrderInput, PlanParams } from "../src/lib/planning/types.ts";

const fx = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url), "utf8"));
const P = fx.params;
const params: PlanParams = {
  hoursPerDay: P["Hours per production day"], defaultDays: P["Default available production days per machine (month)"],
  defaultEfficiency: P["Default efficiency / availability factor"], planStart: P["Plan month start date"], planEnd: P["Plan month end date"],
  weekendCode: P["Weekend code (WORKDAY.INTL)"], matchLevel: P["Machine match level"], stickinessHours: P["Same-material stickiness (hours)"],
  overloadThreshold: P["Overload threshold (utilization)"], warnThreshold: P["Near-limit warning (utilization)"], hoursTolerance: P["Hours cross-check tolerance (h)"],
  completedToleranceM: 50, expectedMachines: 19, expected28: 14, expected32: 4, expected22: 1
};
const machines: MachineDef[] = fx.machines.map((m: any, i: number) => {
  const g = String(m.group).trim();
  return { machineNo: m.no, group: g, gauge: g.slice(-3), bar: g.substring(0, g.indexOf("BAR") + 3), availDays: m.days ?? null, efficiency: m.eff ?? null, active: true, sortOrder: i + 1 };
});
const rateMap = buildRateMap(fx.rates.map((r: any) => ({ greigeId: r.greige, mtrPerDay: r.mtrDay })));
const poKo = buildPoKoMap(fx.poko.map((r: any) => ({ legacyNo: String(r.legacy), poNumber: String(r.po) })));
const rolls = resolveRolls(fx.rolls.map((r: any) => ({ rollId: String(r.rollId), knitOrder: String(r.knitOrder), mtrs: Number(r.mtrs) || 0, kg: Number(r.kg) || 0, machineNo: Number(r.machine), prodDate: null })), poKo);
const domMachine = dominantMachineByPo(rolls);
const conf = confirmedByPo(rolls);

let bad = 0;
const fail = (m: string) => { bad++; if (bad < 40) console.log("MISMATCH", m); };
const near = (a: any, b: any) => (a === null || a === undefined || a === "") ? (b === null || b === undefined || b === "") : Math.abs(Number(a) - Number(b)) < 1e-6;

const orders: OrderInput[] = fx.orders.map((o: any, i: number) => {
  const ex = fx.expected[i];
  const bg = barGaugeFromDescription(o.desc);
  const greige = greigeFromDescription(o.desc);
  if (bg !== String(o.x_bar).trim()) fail(`barGauge line ${i + 1}: ${bg} vs ${o.x_bar}`);
  if (greige !== o.x_greige) fail(`greige line ${i + 1}: ${greige} vs ${o.x_greige}`);
  const rate = rateMap.get(greige.toUpperCase()) ?? null;
  if (!near(rate, o.x_rate)) fail(`rate line ${i + 1}: ${rate} vs ${o.x_rate}`);
  if (rate !== null && dayRequiredText(o.qty, rate, 16) !== o.x_day) fail(`day text line ${i + 1}: ${dayRequiredText(o.qty, rate, 16)} vs ${o.x_day}`);
  const T = conf.get(String(o.po)) ?? 0;
  const dm = domMachine.get(String(o.po)) ?? null;
  if (dm !== (ex.lock ?? null)) fail(`derived machine lock line ${i + 1}: ${dm} vs ${ex.lock}`);
  if (!near(T, ex.T)) fail(`confirmed line ${i + 1}: ${T} vs ${ex.T}`);
  return { line: i + 1, poNumber: String(o.po), materialCode: o.material, description: o.desc, greigeId: greige, rate, qty: o.qty, barGauge: bg,
    confirmedQty: T, lockedMachine: ex.lock ?? null, priority: ex.prio ?? null, dueDate: ex.due ?? null, sortKeyOverride: null };
});

const res = runAllocation({ params, machines, orders });
res.orders.forEach((r, i) => {
  const ex = fx.expected[i];
  const tag = `line ${r.line} PO ${r.poNumber}`;
  if (!near(r.runHours, ex.hours)) fail(`${tag} hours ${r.runHours} vs ${ex.hours}`);
  if (r.status !== ex.status) fail(`${tag} status ${r.status} vs ${ex.status}`);
  if (r.rank !== ex.rank) fail(`${tag} rank ${r.rank} vs ${ex.rank}`);
  const exMachine = ex.machine;
  const myMachine = r.state === "ALLOCATED" ? r.machineNo : r.state === "COMPLETED" ? "COMPLETED" : "UNALLOCATED";
  if (String(myMachine) !== String(exMachine)) fail(`${tag} machine ${myMachine} vs ${exMachine}`);
  if (r.state === "ALLOCATED") {
    if (!near(r.startHours, ex.start_h) || !near(r.endHours, ex.end_h)) fail(`${tag} hours window ${r.startHours}-${r.endHours} vs ${ex.start_h}-${ex.end_h}`);
    if (r.seqOnMachine !== ex.seq) fail(`${tag} seq ${r.seqOnMachine} vs ${ex.seq}`);
    if (r.startDate !== ex.sdate || r.endDate !== ex.edate) fail(`${tag} dates ${r.startDate}..${r.endDate} vs ${ex.sdate}..${ex.edate}`);
    if ((r.changeover ? 1 : 0) !== ex.chg) fail(`${tag} changeover ${r.changeover} vs ${ex.chg}`);
    if (r.finishesWithinMonth !== ex.within) fail(`${tag} within ${r.finishesWithinMonth} vs ${ex.within}`);
  }
});
res.machineLoad.forEach((m, i) => {
  const e = fx.expMachines[i];
  if (m.machineNo !== e[0] || m.orders !== e[3] || !near(m.allocatedQty, e[4]) || !near(m.loadHours, e[5]) || !near(m.capacityHours, e[6]) || !near(m.utilization, e[7]) || m.flag !== e[8] || m.changeovers !== e[11])
    fail(`machine ${m.machineNo}: ${JSON.stringify([m.orders, m.allocatedQty, m.loadHours, m.utilization, m.flag, m.changeovers])} vs ${JSON.stringify(e)}`);
});
res.gaugeSummary.forEach((g, i) => {
  const e = fx.expGauge[i];
  if (g.gauge !== e[0] || g.orders !== e[1] || !near(g.demandHours, e[2]) || !near(g.capacityHours, e[4]) || !near(g.allocatedHours, e[6])) fail(`gauge ${g.gauge}: ${JSON.stringify(g)} vs ${JSON.stringify(e)}`);
});
const alloc = res.orders.filter(r => r.state === "ALLOCATED").length;
console.log(`orders=${res.orders.length} allocated=${alloc} completed=${res.totals.completed} inProgress=${res.totals.inProgress} unallocated=${res.totals.unallocated}`);
console.log(bad === 0 ? "PARITY OK: every compared value matches the Excel workbook" : `FAILED: ${bad} mismatches`);

// ---- Scenario 2: manual machines cleared (= "Reset to automatic"), weekend code 17, priority + due-date inputs.
// Expected values were produced by recalculating the workbook itself (LibreOffice) with those inputs.
const sc = fx.scenario2;
const orders2: OrderInput[] = orders.map(o => ({ ...o, lockedMachine: null, priority: o.line === 6 ? 1 : o.line === 8 ? 3 : null, dueDate: o.line === 16 ? "2026-11-10" : null }));
const res2 = runAllocation({ params: { ...params, weekendCode: 17 }, machines, orders: orders2 });
res2.orders.forEach((r, i) => {
  const ex = sc.expected[i];
  const tag = `S2 line ${r.line}`;
  if (r.rank !== ex.rank) fail(`${tag} rank ${r.rank} vs ${ex.rank}`);
  const mine = r.state === "ALLOCATED" ? r.machineNo : r.state === "COMPLETED" ? "COMPLETED" : "UNALLOCATED";
  if (String(mine) !== String(ex.machine)) fail(`${tag} machine ${mine} vs ${ex.machine}`);
  if (r.state === "ALLOCATED") {
    if (!near(r.startHours, ex.start_h) || !near(r.endHours, ex.end_h) || r.seqOnMachine !== ex.seq) fail(`${tag} window/seq`);
    if (r.startDate !== ex.sdate || r.endDate !== ex.edate) fail(`${tag} dates ${r.startDate}..${r.endDate} vs ${ex.sdate}..${ex.edate}`);
    if ((r.changeover ? 1 : 0) !== ex.chg || r.finishesWithinMonth !== ex.within) fail(`${tag} chg/within`);
  }
});
res2.machineLoad.forEach((m, i) => {
  const e = sc.expMachines[i];
  if (m.orders !== e[3] || !near(m.loadHours, e[5]) || m.flag !== e[8] || m.changeovers !== e[11]) fail(`S2 machine ${m.machineNo}`);
});
console.log(`scenario 2: allocated=${res2.orders.filter(r => r.state === "ALLOCATED").length}`);
console.log(bad === 0 ? "ALL SCENARIOS MATCH EXCEL" : `FAILED: ${bad}`);
process.exit(bad === 0 ? 0 : 1);
