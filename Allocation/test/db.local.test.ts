// Persistence / versioning test through the real db.ts code (local-storage mode; the SQL function mirrors the same rules).
// Run: node --experimental-strip-types --import ./test/register.mjs test/db.local.test.ts
import { readFileSync } from "node:fs";
const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => (store.has(k) ? store.get(k)! : null), setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } };
const { getPlanRowVersion, loadAppSettings, saveUsersEditAll, savePlan, loadPlan, listPlans, listHistory, listSnapshots, savePoKoMap, loadPoKoMap, listPoKoBatches, saveMachineMaster, loadMachineMaster } = await import("../src/lib/planning/db.ts");
const U = await import("../src/lib/planning/uploads.ts");
const P = await import("../src/lib/planning/plan.ts");
const fx = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url), "utf8"));

let ok = true; const t = (c: boolean, m: string) => { if (!c) { ok = false; console.log("FAIL", m); } };
const mk = (month: string) => {
  const d = P.emptyDoc(month, P.DEFAULT_MACHINES);
  d.params.weekendCode = 16;
  d.rates = fx.rates.map((r: any) => ({ greigeId: r.greige, mtrPerDay: r.mtrDay }));
  d.poKo = fx.poko.map((r: any) => ({ legacyNo: String(r.legacy), poNumber: String(r.po) }));
  d.rolls = fx.rolls.map((r: any) => ({ rollId: String(r.rollId), knitOrder: String(r.knitOrder), mtrs: r.mtrs, kg: r.kg, machineNo: r.machine, prodDate: "2026-11-17", poOverride: "" }));
  d.orders = fx.orders.map((o: any, i: number) => ({ source: "upload" as const, line: i + 1, poNumber: String(o.po), materialCode: o.material, description: o.desc, qty: o.qty, priority: null, dueDate: null, lockedMachine: null, sortKeyOverride: null, schedStart: null, schedEnd: null }));
  return d;
};
const save = (d: any, status?: any, uploads: any[] = []) => savePlan(d, P.computePlan(d), { who: "tester", status, uploads, snapshotLabel: "test" });

// 1-2: create a plan, save the same plan again
const d0 = mk("2026-11-01");
const s1 = await save(d0, "confirmed", [{ kind: "orders", fileName: "a.xlsx", rows: 96, payload: [], clientId: P.newId() }]);
t(s1.id !== "" && s1.version === 1 && s1.rowVersion === 1, `first save -> id, version 1 (got v${s1.version} rv${s1.rowVersion})`);
const s2 = await save(s1);
t(s2.id === s1.id && s2.version === 1 && s2.rowVersion === 2, `saving the same plan again updates it (v${s2.version} rv${s2.rowVersion})`);
t((await listPlans()).length === 1, "still exactly one plan row");

// double click / retry with the same request id must not create a second plan
const dd = mk("2026-12-01");
const r1 = await save(dd);
const r2 = await save({ ...dd });          // same clientRequestId, id still ""
t(r1.id === r2.id && (await listPlans()).filter(p => p.planMonth === "2026-12-01").length === 1, "repeated submit with the same request id returns the same plan");

// 3: new version of an existing month -> next free number
const nv = await save(P.cloneAsNewVersion(s2, "tester"), "draft");
t(nv.version === 2 && nv.id !== s2.id, `new version gets number 2 (got ${nv.version})`);
const nv2 = await save(P.cloneAsNewVersion(s2, "tester"), "draft");
t(nv2.version === 3, `next new version gets number 3 (got ${nv2.version})`);
const versions = (await listPlans()).filter(p => p.planMonth === "2026-11-01").map(p => p.version).sort();
t(JSON.stringify(versions) === "[1,2,3]", `history keeps all versions ${JSON.stringify(versions)}`);

// 4: edit an existing plan -> update, not insert; orders keep their identity and changes persist
let cur = await loadPlan(s2.id, P.DEFAULT_MACHINES);
const comp = P.computePlan(cur);
const mv = comp.final.orders.find(r => r.status === "Not started" && r.gauge === "28G" && r.state === "ALLOCATED")!;
const target = P.DEFAULT_MACHINES.find(m => m.gauge === "28G" && m.machineNo !== mv.machineNo)!.machineNo;
cur = P.applyMachineChange(cur, comp.final, mv.poNumber, target, false, "tester");
cur = P.addOrder(cur, { poNumber: "999000111", materialCode: "GKTEST", description: "10001 0 0 2BAR 28G TEST", qty: 5000 }, "tester").doc;
const c2 = P.addConfirmation(cur, { poNumber: "999000111", qty: 3250, prodDate: "2026-11-10", machineNo: null, note: "n" }, "tester");
cur = c2.doc;
cur = P.deleteOrder(cur, fx.orders[95].po.toString(), "tester");
const s3 = await save(cur);
t(s3.id === s2.id && s3.version === 1 && s3.rowVersion === 3, "edit saved into the same plan row");
// 7-10: "navigate away, refresh, log out/in" = load it again from storage
const back = await loadPlan(s3.id, P.DEFAULT_MACHINES);
t(back.orders.length === cur.orders.length, `orders persisted (${back.orders.length})`);
t(back.orders.find(o => o.poNumber === mv.poNumber)!.lockedMachine === target, "manual machine persisted");
t(back.orders.some(o => o.poNumber === "999000111" && o.source === "manual"), "manual order persisted");
t(!back.orders.some(o => o.poNumber === String(fx.orders[95].po)), "deleted order stays deleted");
t(back.manualConfirmations.length === 1 && back.manualConfirmations[0].qty === 3250, "manual confirmation persisted");
const cb = P.computePlan(back).final.orders.find(r => r.poNumber === "999000111")!;
t(cb.confirmedQty === 3250 && cb.remainingQty === 1750 && cb.status === "In progress", "progress / remaining recomputed from stored data");
t(JSON.stringify(P.computePlan(back).final.orders.map(r => [r.poNumber, r.machineNo])) === JSON.stringify(P.computePlan(cur).final.orders.map(r => [r.poNumber, r.machineNo])), "reloaded plan allocates exactly like the edited one");
t((await listHistory(s3.id)).length >= 3, "audit history stored");
t((await listSnapshots(s3.id)).length >= 2, "schedule snapshots stored");

// 14-15: same Excel uploaded again -> no duplicates
const raw = back.orders.filter(o => o.source === "upload").map(o => ({ materialCode: o.materialCode, poNumber: o.poNumber, description: o.description, qty: o.qty }));
const merged = P.mergeUploadedOrders(back.orders, raw, false);
const again = await save({ ...back, orders: merged.orders });
const re = await loadPlan(again.id, P.DEFAULT_MACHINES);
t(re.orders.length === back.orders.length && new Set(re.orders.map(o => o.poNumber)).size === re.orders.length, "re-uploaded file created no duplicate orders");

// concurrency: a stale copy must be refused
let refused = false;
try { await save({ ...back }); } catch (e) { refused = /CONFLICT/.test(String((e as Error).message)); }
t(refused, "saving a stale copy of the plan is refused with a CONFLICT message");

// ---- machine working hours persist (plan snapshot + machine master) ----
{
  let d = await loadPlan(again.id, P.DEFAULT_MACHINES);
  const hr = P.setMachineHours(d, 1101, 24, "tester");
  d = hr.doc;
  const sv = await save(d);
  const rl = await loadPlan(sv.id, P.DEFAULT_MACHINES);
  t(rl.machines.find(m => m.machineNo === 1101)!.workingHours === 24 && rl.machines.find(m => m.machineNo === 1102)!.workingHours === null, "24 h on one machine persisted, others unchanged (default)");
  const capL = P.computePlan(rl).final.machineLoad;
  t(capL.find(m => m.machineNo === 1101)!.capacityHours === 26 * 24 && capL.find(m => m.machineNo === 1102)!.capacityHours === 26 * 16, "reloaded capacities: 24 h machine 624 h, default machine 416 h");
  const mm = P.DEFAULT_MACHINES.map(m => (m.machineNo === 1105 ? { ...m, workingHours: 24 as const } : m));
  await saveMachineMaster(mm);
  t((await loadMachineMaster()).find(m => m.machineNo === 1105)!.workingHours === 24, "machine master keeps the 24 h setting");
}

// ---- production uploads: ledger + history persist, totals rebuilt after reload, nothing duplicated ----
{
  let d = await loadPlan(again.id, P.DEFAULT_MACHINES);
  const c = P.computePlan(d);
  const tgt = c.final.orders.find(r => r.status === "Not started" && r.qty && r.qty > 2000)!;
  const prev = U.previewProduction(d, c, [{ rowNo: 2, po: tgt.poNumber, qty: 2500 }], { mode: "daily", sumDuplicates: false, includeFlagged: false, allowModeSwitch: false });
  const up = U.applyProductionUpload(d, prev.items, { mode: "daily", date: "2026-11-20", fileName: "day20.xlsx", fileHash: "H20", totalRows: 1 }, "tester");
  const s1 = await save(up.doc);
  t(s1.pendingBatchIds.length === 0 && s1.pendingRecordIds.length === 0, "pending ids cleared after save");
  const r1 = await loadPlan(s1.id, P.DEFAULT_MACHINES);
  const o1 = P.computePlan(r1).final.orders.find(r => r.poNumber === tgt.poNumber)!;
  t(o1.confirmedQty === 2500 && r1.productionRecords.length === 1 && r1.batches.length === 1, "produced quantity + history persisted");
  const s2 = await save(r1);
  const r2 = await loadPlan(s2.id, P.DEFAULT_MACHINES);
  t(r2.productionRecords.length === 1 && r2.batches.length === 1 && P.computePlan(r2).final.orders.find(r => r.poNumber === tgt.poNumber)!.confirmedQty === 2500, "saving again creates no duplicate production records");
  t(U.findDuplicateProductionBatch(r2, "H20", "daily", "2026-11-20") !== null, "same file/date is recognised after reload");
  // a new version keeps the production history with its own rows
  const nvv = await save(P.cloneAsNewVersion(r2, "tester"), "draft");
  const rn = await loadPlan(nvv.id, P.DEFAULT_MACHINES);
  t(rn.productionRecords.length === 1 && rn.batches.length === 1 && rn.productionRecords[0].id !== r2.productionRecords[0].id && P.computePlan(rn).final.orders.find(r => r.poNumber === tgt.poNumber)!.confirmedQty === 2500, "new version carries the production history");
}

// ---- PO -> KO: global table, upsert by PO, shown on the orders ----
{
  const d = await loadPlan(again.id, P.DEFAULT_MACHINES);
  const po1 = d.orders[0].poNumber, po2 = d.orders[1].poNumber;
  const prev = U.previewPoKo({ ...d, poKo: [] }, [{ rowNo: 2, ko: "9779", po: po1 }, { rowNo: 3, ko: "9780", po: po2 }]);
  const ap = U.applyPoKo({ ...d, poKo: [] }, prev.items, true);
  const batch = U.makeBatch({ kind: "po_ko", fileName: "poko.xlsx", fileHash: "k1", rowsTotal: 2, rowsApplied: 2, rowsSkipped: 0, summary: {}, who: "tester" });
  const res = await savePoKoMap(ap.rows, batch);
  t(res.new === 2, "two new PO->KO rows saved");
  const res2 = await savePoKoMap([{ po_number: po1, ko_number: "9999" }], U.makeBatch({ kind: "po_ko", fileName: "p2.xlsx", fileHash: "k2", rowsTotal: 1, rowsApplied: 1, rowsSkipped: 0, summary: {}, who: "tester" }));
  t(res2.updated === 1, "uploading a changed KO updates the existing PO");
  const map = await loadPoKoMap();
  t(map.length === 2 && map.filter(r => r.poNumber === po1).length === 1 && map.find(r => r.poNumber === po1)!.legacyNo === "9999", "no duplicate PO mapping");
  const r = await loadPlan(again.id, P.DEFAULT_MACHINES);
  t(P.computePlan(r).final.orders.find(o => o.poNumber === po1)!.ko === "9999", "the KO appears with the PO after reload");
  t((await listPoKoBatches()).length === 2, "PO->KO upload history kept");
}

// ---- cross-device refresh helpers + shared-plan setting
{
  const rv = await getPlanRowVersion(again.id);
  const rl = await loadPlan(again.id, P.DEFAULT_MACHINES);
  t(rv !== null && rv === rl.rowVersion, "row version can be read cheaply and equals the loaded plan's version");
  const sv2 = await save(rl);
  t((await getPlanRowVersion(again.id)) === (rl.rowVersion as number) + 1 && sv2.rowVersion === (rl.rowVersion as number) + 1, "another device sees that the version advanced after a save");
  t((await loadAppSettings()).usersEditAllPlans === true, "default: users may edit all plans");
  await saveUsersEditAll(false);
  t((await loadAppSettings()).usersEditAllPlans === false, "admin switch is stored");
}

console.log(ok ? "PERSISTENCE + VERSIONING OK" : "PERSISTENCE TEST FAILED");
process.exit(ok ? 0 : 1);
