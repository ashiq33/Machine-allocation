import { usePersistentState } from "../usePersistent";
import { usePlan } from "../PlanContext";
import { ChangeBar, FlagPill, GaugePill, Kpi, Meter, MachineSelect, PlanGate, PlanHeader, Title, dshort, loadTone, n0, n1, pct } from "../ui";
import type { OrderResult } from "../../lib/planning/types";


function shortDesc(desc: string | null | undefined): string {
  const s = String(desc ?? "").trim();
  if (!s) return "";
  const m = s.match(/^(.*?)\s+\d+BAR\b/i);
  if (m && m[1].trim()) return m[1].trim();
  return s.split(/\s+/).slice(0, 3).join(" ");
}

export default function MachinesPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function Inner({ doc, comp }: { doc: NonNullable<ReturnType<typeof usePlan>["doc"]>; comp: NonNullable<ReturnType<typeof usePlan>["comp"]> }) {
  const { changeMachine, canChangeMachines, updateDoc, reorder, setMachineHours } = usePlan();
  const [gauge, setGauge] = usePersistentState("wk-ui:machines:gauge", "all");
  const [freeze, setFreeze] = usePersistentState("wk-ui:machines:freeze", false);
  const loads = comp.final.machineLoad.filter(m => gauge === "all" || m.gauge === gauge);
  const byMachine = new Map<number, OrderResult[]>();
  comp.final.orders.forEach(r => {
    if (r.state === "ALLOCATED" && r.machineNo !== null) { const a = byMachine.get(r.machineNo) ?? []; a.push(r); byMachine.set(r.machineNo, a); }
  });
  byMachine.forEach(a => a.sort((x, y) => (x.seqOnMachine as number) - (y.seqOnMachine as number)));
  const unalloc = comp.final.orders.filter(r => r.state === "UNALLOCATED");
  const overloaded = comp.final.machineLoad.filter(m => m.flag === "OVERLOAD").length;
  const idle = comp.final.machineLoad.filter(m => m.flag.startsWith("IDLE")).length;
  const setDays = (machineNo: number, v: string) => {
    const n = v.trim() === "" ? null : Number(v);
    if (n !== null && (!Number.isFinite(n) || n < 0)) return;
    updateDoc(d => ({ ...d, machines: d.machines.map(m => (m.machineNo === machineNo ? { ...m, availDays: n } : m)) }));
  };

  return <>
    <Title title="Machine Allocation" subtitle="Every machine with its orders in running sequence. Set each machine to 24 or 16 operating hours, or move an order to another compatible machine - capacity, utilization and dates are recalculated at once." />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Machines" value={String(comp.final.machineLoad.length)} sub={`${doc.machines.filter(m => m.gauge === "28G").length} x 28G / ${doc.machines.filter(m => m.gauge === "32G").length} x 32G / ${doc.machines.filter(m => m.gauge === "22G").length} x 22G`} />
      <Kpi label="Overloaded" value={String(overloaded)} tone={overloaded ? "bad" : "good"} />
      <Kpi label="Idle machines" value={String(idle)} sub="no orders this month" />
      <Kpi label="Unallocated orders" value={String(unalloc.length)} tone={unalloc.length ? "bad" : "good"} />
    </div>
    <ChangeBar />
    <div className="pl-toolbar">
      <select className="pl-select" value={gauge} onChange={e => setGauge(e.target.value)}><option value="all">All gauges</option>{Array.from(new Set(doc.machines.map(m => m.gauge))).sort().map(g => <option key={g}>{g}</option>)}</select>
      <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={freeze} onChange={e => setFreeze(e.target.checked)} /> Keep other orders fixed when I move one</label>
    </div>

    {unalloc.length > 0 && <div className="pl-card" style={{ marginBottom: 16, borderColor: "#fecaca" }}>
      <h3>Unallocated orders ({unalloc.length})</h3><p className="pl-sub-t">These orders could not be given a machine. Fix the data (rate, description) or choose a compatible machine manually.</p>
      {unalloc.map(r => <div key={r.poNumber} className="pl-issue"><b style={{ width: 110 }}>{r.poNumber}</b><span style={{ flex: 1 }}>{r.description} - <span style={{ color: "#b91c1c" }}>{r.flags || "no eligible machine"}</span></span><MachineSelect doc={doc} order={r} disabled={!canChangeMachines} onPick={m => changeMachine(r.poNumber, m, freeze)} /></div>)}
    </div>}

    <div className="pl-grid pl-g3">
      {loads.map(m => {
        const orders = byMachine.get(m.machineNo) ?? [];
        const mdef = doc.machines.find(x => x.machineNo === m.machineNo);
        const cls = m.flag === "OVERLOAD" ? "over" : m.flag === "NEAR LIMIT" ? "near" : m.flag.startsWith("IDLE") ? "idle" : "";
        return <div key={m.machineNo} className={`pl-machine-card ${cls}`}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <b style={{ fontSize: 16, color: "#0F3D3E" }}>{m.machineNo}</b><GaugePill gauge={m.gauge} /><small style={{ color: "#78857f" }}>{m.group}</small>
            <span style={{ marginLeft: "auto" }}><FlagPill flag={m.flag === "IDLE - no orders" ? "IDLE" : m.flag} /></span>
          </div>
          <div style={{ margin: "10px 0 4px", display: "flex", gap: 8, alignItems: "center" }}><div style={{ flex: 1 }}><Meter value={m.utilization} tone={loadTone(m.flag)} /></div><b style={{ fontSize: 12.5 }}>{pct(m.utilization)}</b></div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#5d6d68" }}>
            <span>{m.orders} orders / {n0(m.allocatedQty)} m</span><span>{n1(m.loadHours)} / {n1(m.capacityHours)} h</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#5d6d68", marginTop: 2 }}>
            <span>Free: {n1(m.idleHours)} h</span><span>{m.lastFinish ? `Finish ${dshort(m.lastFinish)}` : "-"}{m.finishesWithinMonth === "LATE" ? " (LATE)" : ""}</span>
          </div>
          <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
            <b>Operating hours</b>
            <select className="pl-select" style={{ padding: "3px 6px" }} disabled={!canChangeMachines} value={mdef?.workingHours ?? ""} title="24 Hours or 16 Hours per day. Capacity, planned quantity and dates are recalculated at once."
              onChange={e => setMachineHours(m.machineNo, e.target.value === "" ? null : Number(e.target.value) === 24 ? 24 : 16)}>
              <option value="">16 Hours (default)</option><option value="16">16 Hours</option><option value="24">24 Hours</option>
            </select>
            <span className={`pl-pill ${m.workingHours === 24 ? "violet" : "grey"}`}>{m.workingHours} h/day</span>
          </div>
          <div style={{ marginTop: 4, display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#5d6d68" }}>
            <span>Month capacity {n1(m.capacityHours)} h</span><span>{m.capacityMeters !== null ? `~ ${n0(m.capacityMeters)} m of this mix` : "no orders yet"}</span>
          </div>
          <div style={{ marginTop: 2, display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#5d6d68" }}>
            <span>Planned {n0(m.allocatedQty)} m</span><span>{m.remainingMeters !== null ? `room for ~ ${n0(m.remainingMeters)} m more` : ""}</span>
          </div>
          <div style={{ marginTop: 8, fontSize: 12 }}>Available days: <input className="pl-input" style={{ width: 64, padding: "3px 6px" }} type="number" min={0} step={0.5} disabled={!canChangeMachines} placeholder={String(doc.params.defaultDays)} value={mdef?.availDays ?? ""} onChange={e => setDays(m.machineNo, e.target.value)} title="Blank = default days from Planning parameters" /></div>
          <div className="pl-mini-list">
            {orders.length === 0 && <div style={{ color: "#78857f" }}>No orders assigned</div>}
            {orders.map(r => <div key={r.poNumber} style={{ alignItems: "center", background: r.lockedMachine !== null ? "#FFFBEB" : undefined }}>
              <span style={{ minWidth: 0 }}><b>{r.seqOnMachine}. {r.poNumber}</b>{r.ko !== "" && <small style={{ color: "#78857f" }}> KO {r.ko}</small>}{shortDesc(r.description) && <><br /><small style={{ color: "#94a3b8", fontWeight: 600 }} title={r.description}>{shortDesc(r.description)}</small></>}<br /><small style={{ color: "#78857f" }}>{n0(r.remainingQty)} m, {n1(r.runHours)} h, {n0(r.dailyCapacityM)} m/day, {dshort(r.startDate)}-{dshort(r.endDate)}{r.status === "In progress" ? " (in progress)" : ""}{r.lockedMachine !== null ? " - locked" : ""}</small></span>
              <span style={{ display: "flex", gap: 4, alignItems: "center", flex: "none" }}>
                <button className="pl-btn small" style={{ padding: "2px 6px" }} disabled={!canChangeMachines} title="Run earlier" onClick={() => reorder(r.poNumber, -1)}>^</button>
                <button className="pl-btn small" style={{ padding: "2px 6px" }} disabled={!canChangeMachines} title="Run later" onClick={() => reorder(r.poNumber, 1)}>v</button>
                <MachineSelect doc={doc} order={r} disabled={!canChangeMachines} onPick={mm => changeMachine(r.poNumber, mm, freeze)} />
              </span>
            </div>)}
          </div>
        </div>;
      })}
    </div>
  </>;
}
