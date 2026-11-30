// Persistence / versioning test through the real db.ts code (local-storage mode; the SQL function mirrors the same rules).
// Run: node --experimental-strip-types --import ./test/register.mjs test/db.local.test.ts
import { readFileSync } from "node:fs";
const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => (store.has(k) ? store.get(k)! : null), setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } };
const { savePlan, loadPlan, listPlans, listHistory, listSnapshots } = await import("../src/lib/planning/db.ts");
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

console.log(ok ? "PERSISTENCE + VERSIONING OK" : "PERSISTENCE TEST FAILED");
process.exit(ok ? 0 : 1);
