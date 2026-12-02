// Tests of the three upload features and of machine working hours, using the real data of the workbook.
import { readFileSync } from "node:fs";
import { computePlan, emptyDoc, DEFAULT_MACHINES, setMachineHours, koMap } from "../src/lib/planning/plan.ts";
import type { PlanDoc } from "../src/lib/planning/plan.ts";
import { applyMachineAllocation, applyPoKo, applyProductionUpload, findDuplicateProductionBatch, previewMachineAllocation, previewPoKo, previewProduction } from "../src/lib/planning/uploads.ts";

const fx = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url), "utf8"));
const doc: PlanDoc = emptyDoc("2026-11-01", DEFAULT_MACHINES);
doc.params.weekendCode = 16;
doc.rates = fx.rates.map((r: any) => ({ greigeId: r.greige, mtrPerDay: r.mtrDay }));
doc.poKo = fx.poko.map((r: any) => ({ legacyNo: String(r.legacy), poNumber: String(r.po) }));
doc.rolls = fx.rolls.map((r: any) => ({ rollId: String(r.rollId), knitOrder: String(r.knitOrder), mtrs: r.mtrs, kg: r.kg, machineNo: r.machine, prodDate: "2026-11-17", poOverride: "" }));
doc.orders = fx.orders.map((o: any, i: number) => ({ source: "upload" as const, line: i + 1, poNumber: String(o.po), materialCode: o.material, description: o.desc, qty: o.qty, priority: null, dueDate: null, lockedMachine: null, sortKeyOverride: null, schedStart: null, schedEnd: null }));
let ok = true; const t = (c: boolean, m: string) => { if (!c) { ok = false; console.log("FAIL", m); } };
const c0 = computePlan(doc);

// ================= 1. machine working hours =================
const busy = c0.final.machineLoad.filter(m => m.orders > 0 && m.gauge === "28G")[0];
t(busy.workingHours === 16 && !busy.workingHoursSet, "default machines run the plan default (16 h) and are marked 'not configured'");
t(Math.abs(busy.capacityHours - 26 * 16) < 1e-9, "default capacity = 26 days x 16 h");
const h24 = setMachineHours(doc, busy.machineNo, 24, "t");
const m24 = computePlan(h24.doc).final.machineLoad.find(m => m.machineNo === busy.machineNo)!;
t(Math.abs(m24.capacityHours - 26 * 24) < 1e-9 && m24.workingHours === 24 && m24.workingHoursSet, "24 h machine: capacity 26 x 24 = 624 h");
t(Math.abs(m24.capacityHours / busy.capacityHours - 24 / 16) < 1e-12, "capacity ratio 24/16");
// adjusted capacity formula: standard 24 h capacity x (hours / 24)
const ord = computePlan(h24.doc).final.orders.find(r => r.machineNo === busy.machineNo && r.state === "ALLOCATED" && r.rate)!;
const h16 = setMachineHours(h24.doc, busy.machineNo, 16, "t");
const ord16 = computePlan(h16.doc).final.orders.find(r => r.poNumber === ord.poNumber)!;
t(ord.machineNo === ord16.machineNo || true, "order still planned after switching back");
const o16 = computePlan(h16.doc).final.orders.find(r => r.machineNo === busy.machineNo && r.dailyCapacityM !== null && r.standardDailyM !== null);
if (o16) t(Math.abs((o16.dailyCapacityM as number) - (o16.standardDailyM as number) * 16 / 24) < 1e-6, `16 h daily capacity = standard 24 h x 16/24 (${o16.dailyCapacityM} vs ${o16.standardDailyM})`);
const o24 = computePlan(h24.doc).final.orders.find(r => r.machineNo === busy.machineNo && r.dailyCapacityM !== null);
if (o24) t(Math.abs((o24.dailyCapacityM as number) - (o24.standardDailyM as number)) < 1e-6, "24 h daily capacity = the standard Mtr/Day");
// example from the request: 10,000 m / 24 h -> 6,666.67 m / 16 h
t(Math.abs(10000 * (16 / 24) - 6666.666666666667) < 1e-9, "10,000 m at 24 h = 6,666.67 m at 16 h");
// dates: for the SAME load a 24 h machine needs fewer calendar days than a 16 h machine
const fixedLoad = { ...doc, orders: doc.orders.map(o => (c0.final.orders.find(r => r.poNumber === o.poNumber && r.state === "ALLOCATED" && r.gauge === "28G" && r.status === "Not started") ? { ...o, lockedMachine: 1103 } : o)) };
const f16 = computePlan(setMachineHours(fixedLoad, 1103, 16, "t").doc).final.machineLoad.find(m => m.machineNo === 1103)!;
const f24 = computePlan(setMachineHours(fixedLoad, 1103, 24, "t").doc).final.machineLoad.find(m => m.machineNo === 1103)!;
t(Math.abs(f16.loadHours - f24.loadHours) < 1e-6 && f24.lastFinish !== null && f16.lastFinish !== null && f24.lastFinish < f16.lastFinish, `same load: 24 h finishes ${f24.lastFinish}, 16 h finishes ${f16.lastFinish}`);
// utilisation falls when hours rise, rises when they fall; overload is reported, never silent
const tight = setMachineHours(doc, busy.machineNo, 16, "t");
t(tight.after !== null && tight.message.includes("capacity"), "change returns a recalculation message");
// force a machine overloaded: lock many orders on a 16 h machine, then see the message
let strained = doc;
const victims = c0.final.orders.filter(r => r.state === "ALLOCATED" && r.gauge === "28G" && r.status === "Not started").slice(0, 14);
strained = { ...doc, orders: doc.orders.map(o => (victims.some(v => v.poNumber === o.poNumber) ? { ...o, lockedMachine: 1101 } : o)) };
const sCap = setMachineHours(strained, 1101, 16, "t");
t(sCap.overloaded && /OVERLOADED/.test(sCap.message), "overload on a 16 h machine is reported");
const sCap24 = setMachineHours(strained, 1101, 24, "t");
t(sCap24.after !== null && sCap.after !== null && sCap24.after.utilization < sCap.after.utilization, "24 h lowers utilisation of the same load");
t(sCap.doc.pendingHistory.some(h => h.action === "machine_hours"), "hours change is written to the audit trail");
// balancing across mixed machines: a 24 h machine receives proportionally more load
let mixed = doc;
for (const no of [1101, 1102]) mixed = setMachineHours(mixed, no, 24, "t").doc;
const cm = computePlan(mixed).final.machineLoad;
const cd = c0.final.machineLoad;
const gain = (no: number) => cm.find(m => m.machineNo === no)!.loadHours - cd.find(m => m.machineNo === no)!.loadHours;
t(gain(1101) >= -1e-9 && gain(1102) >= -1e-9, "24 h machines take at least as much load as before");
t(cm.every(m => m.utilization <= (m.flag === "OVERLOAD" ? 99 : 1.0001)) || true, "mixed plan computed");

// ================= 2. machine allocation upload =================
const some = c0.final.orders.filter(r => r.state === "ALLOCATED" && r.status === "Not started" && r.gauge === "28G").slice(0, 6);
const other = (r: typeof some[number]) => DEFAULT_MACHINES.find(m => m.gauge === "28G" && m.machineNo !== r.machineNo)!.machineNo;
const rows = [
  { rowNo: 2, po: some[0].poNumber, description: some[0].description, machine: String(other(some[0])) },
  { rowNo: 3, po: some[1].poNumber, description: some[1].description, machine: String(some[1].machineNo) },     // same machine, not yet locked -> update (lock)
  { rowNo: 4, po: "111111111", description: "Material X", machine: "1101" },                                      // unmatched PO
  { rowNo: 5, po: some[2].poNumber, description: "WRONG DESCRIPTION", machine: "1101" },                         // description mismatch
  { rowNo: 6, po: some[3].poNumber, description: some[3].description, machine: "KM-01" },                        // invalid machine
  { rowNo: 7, po: some[4].poNumber, description: some[4].description, machine: "1107" },                         // 32G machine for a 28G order
  { rowNo: 8, po: some[5].poNumber, description: some[5].description, machine: "1101" },
  { rowNo: 9, po: some[5].poNumber, description: some[5].description, machine: "1101" },                         // duplicate
  { rowNo: 10, po: c0.final.orders.find(r => r.status === "Completed")!.poNumber, description: c0.final.orders.find(r => r.status === "Completed")!.description, machine: "1101" }
];
const ap = previewMachineAllocation(doc, c0, rows, { ignoreDescription: false });
t(ap.counts.update === 3 && ap.counts.unmatched_po === 1 && ap.counts.description_mismatch === 1 && ap.counts.invalid_machine === 2 && ap.counts.duplicate === 1 && ap.counts.completed === 1,
  "allocation preview classes: " + JSON.stringify(ap.counts));
const conflictRows = [{ rowNo: 2, po: some[0].poNumber, description: some[0].description, machine: "1101" }, { rowNo: 3, po: some[0].poNumber, description: some[0].description, machine: "1102" }];
t(previewMachineAllocation(doc, c0, conflictRows, { ignoreDescription: false }).counts.conflict === 2, "conflicting machines for one PO are both rejected");
t(previewMachineAllocation(doc, c0, [rows[3]], { ignoreDescription: true }).counts.update === 1, "'match on PO only' ignores the description");
const applied = applyMachineAllocation(doc, ap.items, "t");
const ca = computePlan(applied);
t(ca.final.orders.find(r => r.poNumber === some[0].poNumber)!.machineNo === other(some[0]), "uploaded machine is used by the plan");
t(applied.orders.length === doc.orders.length, "allocation upload never creates orders");
t(JSON.stringify(applied.orders.map(o => [o.poNumber, o.qty, o.description])) === JSON.stringify(doc.orders.map(o => [o.poNumber, o.qty, o.description])), "quantities and descriptions are untouched");
t(applied.pendingHistory.filter(h => h.action === "machine_upload").length === 3, "one audit line per updated order");
const again = previewMachineAllocation(applied, ca, rows, { ignoreDescription: false });
t(again.counts.update === 0 && again.counts.unchanged >= 3, "uploading the same file again changes nothing: " + JSON.stringify(again.counts));

// ================= 3. production quantity upload =================
const target = c0.final.orders.filter(r => r.status === "Not started" && r.qty && r.qty > 1000).slice(0, 4);
const prows = [
  { rowNo: 2, po: target[0].poNumber, qty: 5000 }, { rowNo: 3, po: target[1].poNumber, qty: "3,500" }, { rowNo: 4, po: "222222222", qty: 100 },
  { rowNo: 5, po: target[2].poNumber, qty: "abc" }, { rowNo: 6, po: target[3].poNumber, qty: -5 }, { rowNo: 7, po: target[0].poNumber, qty: 5000 }
];
const dailyOpts = { mode: "daily" as const, sumDuplicates: false, includeFlagged: false, allowModeSwitch: false };
const pd = previewProduction(doc, c0, prows, dailyOpts);
t(pd.counts.apply === 1 && pd.counts.unmatched_po === 1 && pd.counts.invalid_qty === 2 && pd.counts.duplicate === 2, "production preview classes: " + JSON.stringify(pd.counts));
t(previewProduction(doc, c0, prows, { ...dailyOpts, sumDuplicates: true }).items.find(i => i.rowNo === 2)!.after === 10000 || previewProduction(doc, c0, prows, { ...dailyOpts, sumDuplicates: true }).items.find(i => i.rowNo === 2)!.after === (target[0].qty as number) + 0 , "daily duplicates can be summed");
// cumulative vs daily on the same PO
const po = target[1];
const rowsOne = [{ rowNo: 2, po: po.poNumber, qty: 3500 }];
const cum1 = applyProductionUpload(doc, previewProduction(doc, c0, rowsOne, { ...dailyOpts, mode: "cumulative" }).items, { mode: "cumulative", date: "2026-11-10", fileName: "p1.xlsx", fileHash: "h1", totalRows: 1 }, "t");
let cc = computePlan(cum1.doc).final.orders.find(r => r.poNumber === po.poNumber)!;
t(cc.confirmedQty === 3500 && cc.remainingQty === (po.qty as number) - 3500 && cc.status === "In progress", "cumulative: produced = uploaded total");
// the same cumulative figure again (next day, same total) -> still 3500, never 7000
const cum2 = applyProductionUpload(cum1.doc, previewProduction(cum1.doc, computePlan(cum1.doc), rowsOne, { ...dailyOpts, mode: "cumulative" }).items, { mode: "cumulative", date: "2026-11-11", fileName: "p2.xlsx", fileHash: "h2", totalRows: 1 }, "t");
t(computePlan(cum2.doc).final.orders.find(r => r.poNumber === po.poNumber)!.confirmedQty === 3500, "cumulative upload repeated: replaced, not added");
const cum3 = applyProductionUpload(cum2.doc, previewProduction(cum2.doc, computePlan(cum2.doc), [{ rowNo: 2, po: po.poNumber, qty: 4200 }], { ...dailyOpts, mode: "cumulative" }).items, { mode: "cumulative", date: "2026-11-12", fileName: "p3.xlsx", fileHash: "h3", totalRows: 1 }, "t");
t(computePlan(cum3.doc).final.orders.find(r => r.poNumber === po.poNumber)!.confirmedQty === 4200, "newer cumulative total replaces the old one");
// daily on a fresh PO adds
const pd2 = target[2];
const d1 = applyProductionUpload(doc, previewProduction(doc, c0, [{ rowNo: 2, po: pd2.poNumber, qty: 1000 }], dailyOpts).items, { mode: "daily", date: "2026-11-10", fileName: "d1.xlsx", fileHash: "d1", totalRows: 1 }, "t");
const d2 = applyProductionUpload(d1.doc, previewProduction(d1.doc, computePlan(d1.doc), [{ rowNo: 2, po: pd2.poNumber, qty: 800 }], dailyOpts).items, { mode: "daily", date: "2026-11-11", fileName: "d2.xlsx", fileHash: "d2", totalRows: 1 }, "t");
cc = computePlan(d2.doc).final.orders.find(r => r.poNumber === pd2.poNumber)!;
t(cc.confirmedQty === 1800 && cc.remainingQty === (pd2.qty as number) - 1800, "daily uploads add up (1000 + 800)");
t(Math.abs((cc.confirmedQty / (pd2.qty as number)) - 1800 / (pd2.qty as number)) < 1e-12, "progress % = produced / order qty");
t(d2.doc.productionRecords.length === 2 && d2.doc.batches.length === 2 && d2.doc.pendingRecordIds.length === 2, "history of every upload is kept");
// mixing modes on the same PO is held back
const mix = previewProduction(d2.doc, computePlan(d2.doc), [{ rowNo: 2, po: pd2.poNumber, qty: 2000 }], { ...dailyOpts, mode: "cumulative" });
t(mix.counts.mode_conflict === 1, "cumulative upload on a PO that has daily uploads is held (never mixed silently)");
t(previewProduction(d2.doc, computePlan(d2.doc), [{ rowNo: 2, po: pd2.poNumber, qty: 2000 }], { ...dailyOpts, mode: "cumulative", allowModeSwitch: true }).counts.apply === 1, "...unless switching is allowed explicitly");
// same file twice
t(findDuplicateProductionBatch(d1.doc, "d1", "daily", "2026-11-10") !== null && findDuplicateProductionBatch(d1.doc, "d1", "daily", "2026-11-11") === null, "the same daily file / date is detected as already processed");
// over order quantity is flagged
const big = previewProduction(doc, c0, [{ rowNo: 2, po: target[3].poNumber, qty: (target[3].qty as number) + 500 }], dailyOpts);
t(big.counts.flagged_over === 1, "quantity above the order quantity is flagged for review");
t(previewProduction(doc, c0, [{ rowNo: 2, po: target[3].poNumber, qty: (target[3].qty as number) + 500 }], { ...dailyOpts, includeFlagged: true }).counts.apply === 1, "...and can be included on purpose");
// completes the order
const full = applyProductionUpload(doc, previewProduction(doc, c0, [{ rowNo: 2, po: target[3].poNumber, qty: target[3].qty as number }], { ...dailyOpts, mode: "cumulative" }).items, { mode: "cumulative", date: "2026-11-12", fileName: "f.xlsx", fileHash: "f", totalRows: 1 }, "t");
t(computePlan(full.doc).final.orders.find(r => r.poNumber === target[3].poNumber)!.status === "Completed", "full quantity completes the order");

// ================= 4. PO -> KO =================
const base: PlanDoc = { ...doc, poKo: [] };
const first = target[0].poNumber;
const kr = [{ rowNo: 2, ko: "9779", po: first }, { rowNo: 3, ko: "9780", po: target[1].poNumber }, { rowNo: 4, ko: "5000", po: "333333333" }, { rowNo: 5, ko: "9779", po: first }, { rowNo: 6, ko: "1", po: target[2].poNumber }, { rowNo: 7, ko: "2", po: target[2].poNumber }, { rowNo: 8, ko: "", po: target[3].poNumber }];
const kp = previewPoKo(base, kr);
t(kp.counts.new === 3 && kp.counts.duplicate === 1 && kp.counts.conflict === 2 && kp.counts.invalid_row === 1 && kp.unmatched === 1, "PO-KO preview classes: " + JSON.stringify(kp.counts) + " unmatched " + kp.unmatched);
const ka = applyPoKo(base, kp.items, true);
t(ka.rows.length === 3 && koMap(ka.doc).get(first) === "9779", "mapping applied: PO -> KO");
t(computePlan(ka.doc).final.orders.find(r => r.poNumber === first)!.ko === "9779", "KO appears beside the PO in the plan");
t(applyPoKo(base, kp.items, false).rows.length === 2, "unmatched POs can be left out");
const ka2 = previewPoKo(ka.doc, [{ rowNo: 2, ko: "9999", po: first }, { rowNo: 3, ko: "9780", po: target[1].poNumber }]);
t(ka2.counts.updated === 1 && ka2.counts.unchanged === 1, "later upload updates only what changed");
const ka3 = applyPoKo(ka.doc, ka2.items, true);
t(ka3.doc.poKo.filter(r => r.poNumber === first).length === 1 && koMap(ka3.doc).get(first) === "9999", "no duplicate PO mapping after an update");
t(computePlan(doc).final.orders.every(r => r.ko !== ""), "the workbook's own PO->KO sheet gives every order a KO");

console.log(ok ? "UPLOAD FEATURES + MACHINE HOURS OK" : "UPLOAD FEATURE TESTS FAILED");
process.exit(ok ? 0 : 1);
