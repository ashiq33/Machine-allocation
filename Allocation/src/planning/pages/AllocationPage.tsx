import { useMemo, useState } from "react";
import { usePersistentState } from "../usePersistent";
import { ArrowDown, ArrowUp, Download, Search } from "lucide-react";
import { usePlan } from "../PlanContext";
import { ChangeBar, FlagPill, GaugePill, Kpi, Meter, MachineSelect, PlanGate, PlanHeader, StatusPill, Title, dshort, loadTone, n0, n1, pct } from "../ui";
import type { OrderResult } from "../../lib/planning/types";
import { exportPlanWorkbook } from "../../lib/planning/export";

type SortKey = "po" | "desc" | "qty" | "gauge" | "machine" | "planned" | "produced" | "remaining" | "status" | "seq";

export default function AllocationPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function Inner({ doc, comp }: { doc: NonNullable<ReturnType<typeof usePlan>["doc"]>; comp: NonNullable<ReturnType<typeof usePlan>["comp"]> }) {
  const { changeMachine, canChangeMachines, setNotice } = usePlan();
  const [q, setQ] = usePersistentState("wk-ui:alloc:q", "");
  const [gauge, setGauge] = usePersistentState("wk-ui:alloc:gauge", "all");
  const [machine, setMachine] = usePersistentState("wk-ui:alloc:machine", "all");
  const [status, setStatus] = usePersistentState("wk-ui:alloc:status", "all");
  const [sortKey, setSortKey] = usePersistentState<SortKey>("wk-ui:alloc:sort", "seq");
  const [asc, setAsc] = usePersistentState("wk-ui:alloc:asc", true);
  const [freeze, setFreeze] = usePersistentState("wk-ui:alloc:freeze", false);
  const [page, setPage] = useState(0);
  const [exporting, setExporting] = useState(false);
  const PAGE = 40;
  const t = comp.final.totals;
  const manualBy = useMemo(() => { const m = new Map<string, boolean>(); doc.orders.forEach(o => m.set(o.poNumber, o.lockedMachine !== null)); return m; }, [doc.orders]);
  const autoBy = useMemo(() => { const m = new Map<string, number | null>(); comp.auto.orders.forEach(r => m.set(r.poNumber, r.state === "ALLOCATED" ? r.machineNo : null)); return m; }, [comp.auto]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    const list = comp.final.orders.filter(r => {
      if (term && !(r.poNumber.toLowerCase().includes(term) || r.ko.toLowerCase().includes(term) || r.description.toLowerCase().includes(term) || r.materialCode.toLowerCase().includes(term))) return false;
      if (gauge !== "all" && r.gauge !== gauge) return false;
      if (machine !== "all" && String(r.machineNo) !== machine) return false;
      if (status !== "all" && r.status !== status && r.state !== status) return false;
      return true;
    });
    const val = (r: OrderResult): string | number => {
      switch (sortKey) {
        case "po": return r.poNumber; case "desc": return r.description; case "qty": return r.qty ?? 0; case "gauge": return r.gauge;
        case "machine": return r.machineNo ?? 99999; case "planned": return r.state === "ALLOCATED" ? r.remainingQty ?? 0 : 0; case "produced": return r.confirmedQty;
        case "remaining": return r.remainingQty ?? 0; case "status": return r.status; default: return (r.machineNo ?? 99999) * 1000 + (r.seqOnMachine ?? 0);
      }
    };
    list.sort((a, b) => { const x = val(a), y = val(b); const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true }); return asc ? c : -c; });
    return list;
  }, [comp.final.orders, q, gauge, machine, status, sortKey, asc]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const view = rows.slice(Math.min(page, pages - 1) * PAGE, Math.min(page, pages - 1) * PAGE + PAGE);
  const sortBy = (k: SortKey) => { if (k === sortKey) setAsc(!asc); else { setSortKey(k); setAsc(true); } setPage(0); };
  const Th = ({ k, children, num }: { k: SortKey; children: string; num?: boolean }) => <th className={`sortable ${num ? "num" : ""}`} onClick={() => sortBy(k)}>{children}{sortKey === k && (asc ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}</th>;
  const spare = comp.final.machineLoad.filter(m => m.flag !== "OVERLOAD" && m.idleHours > 0).length;
  const plannedProduction = comp.final.orders.filter(r => r.state !== "UNALLOCATED").reduce((s, r) => s + (r.qty ?? 0), 0);

  const doExport = async () => {
    setExporting(true);
    try { await exportPlanWorkbook(doc, comp); } catch (e) { setNotice({ kind: "error", text: `Export failed: ${e instanceof Error ? e.message : String(e)}` }); } finally { setExporting(false); }
  };

  return <>
    <Title title="Allocation Results" subtitle="Automatic allocation from the Excel workbook logic, plus any manual machine changes. Change a machine in the Action column - loads, dates and utilization are recalculated immediately."
      action={<button className="pl-btn" onClick={() => void doExport()} disabled={exporting}><Download size={15} />{exporting ? "Preparing..." : "Export to Excel"}</button>} />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Total PO count" value={n0(t.poCount)} sub={`${t.completed} completed / ${t.inProgress} in progress / ${t.notStarted} not started`} />
      <Kpi label="Total order qty (m)" value={n0(t.totalOrderQty)} />
      <Kpi label="Total planned production (m)" value={n0(plannedProduction)} sub="orders in the plan" />
      <Kpi label="Total allocated qty (m)" value={n0(t.totalAllocatedQty)} sub="remaining qty on machines" />
      <Kpi label="Total remaining qty (m)" value={n0(t.totalRemainingQty)} sub={`${n0(t.totalConfirmedQty)} m produced`} />
      <Kpi label="Available machines" value={`${spare} / ${comp.final.machineLoad.length}`} sub="with spare capacity" />
      <Kpi label="Machine utilization" value={pct(t.utilization)} tone={t.utilization > 1 ? "bad" : t.utilization > 0.9 ? "warn" : undefined} />
      <Kpi label="Unallocated / late" value={`${t.unallocated} / ${t.late}`} tone={t.unallocated || t.late ? "bad" : "good"} />
    </div>
    <ChangeBar />
    <div className="pl-toolbar">
      <div style={{ position: "relative" }}><Search size={14} style={{ position: "absolute", left: 9, top: 11, color: "#78857f" }} /><input className="pl-input" style={{ paddingLeft: 28, width: 260 }} placeholder="Search PO or description" value={q} onChange={e => { setQ(e.target.value); setPage(0); }} /></div>
      <select className="pl-select" value={gauge} onChange={e => { setGauge(e.target.value); setPage(0); }}><option value="all">All gauges</option>{Array.from(new Set(doc.machines.map(m => m.gauge))).sort().map(g => <option key={g} value={g}>{g}</option>)}</select>
      <select className="pl-select" value={machine} onChange={e => { setMachine(e.target.value); setPage(0); }}><option value="all">All machines</option>{doc.machines.map(m => <option key={m.machineNo} value={m.machineNo}>{m.machineNo} ({m.gauge})</option>)}</select>
      <select className="pl-select" value={status} onChange={e => { setStatus(e.target.value); setPage(0); }}><option value="all">All statuses</option><option>Not started</option><option>In progress</option><option>Completed</option><option>UNALLOCATED</option></select>
      <label style={{ fontSize: 12.5 }} title="When ON, changing one machine keeps every other order exactly where it is. When OFF the engine re-balances the others (like typing a machine in the Excel workbook)."><input type="checkbox" checked={freeze} onChange={e => setFreeze(e.target.checked)} /> Keep other orders fixed</label>
      <span className="grow" /><span style={{ fontSize: 12.5, color: "#6b7a75" }}>{rows.length} of {comp.final.orders.length} orders</span>
    </div>
    <div className="pl-tablewrap">
      <table className="pl-table">
        <thead><tr><Th k="po">PO Number</Th><th>KO (Legacy)</th><Th k="desc">Description</Th><Th k="qty" num>Order Qty</Th><Th k="gauge">Gauge</Th><Th k="machine">Assigned Machine</Th><Th k="seq" num>Seq</Th><Th k="planned" num>Planned Qty</Th><Th k="produced" num>Produced Qty</Th><Th k="remaining" num>Remaining Qty</Th><Th k="status">Status</Th><th>Dates</th><th>Action</th></tr></thead>
        <tbody>
          {view.map(r => {
            const manual = manualBy.get(r.poNumber) === true;
            const auto = autoBy.get(r.poNumber) ?? null;
            return <tr key={r.poNumber} className={`${manual ? "manual" : ""} ${r.state === "COMPLETED" ? "done" : ""}`}>
              <td><b>{r.poNumber}</b></td>
              <td>{r.ko !== "" ? r.ko : <span style={{ color: "#a3aeaa" }}>-</span>}</td>
              <td style={{ maxWidth: 330, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={r.description}>{r.description}</td>
              <td className="num">{n0(r.qty)}</td>
              <td><GaugePill gauge={r.gauge} /></td>
              <td>{r.state === "ALLOCATED" ? <><b>{r.machineNo}</b>{manual && <span className="pl-pill amber" style={{ marginLeft: 6 }} title={`Automatic allocation: ${auto ?? "none"}`}>MANUAL{auto !== null && auto !== r.machineNo ? ` (auto ${auto})` : ""}</span>}</> : <StatusPill status={r.state} />}</td>
              <td className="num">{r.seqOnMachine ?? "-"}</td>
              <td className="num">{r.state === "ALLOCATED" ? n0(r.remainingQty) : 0}</td>
              <td className="num">{n0(r.confirmedQty)}</td>
              <td className="num">{n0(r.remainingQty)}</td>
              <td><StatusPill status={r.status} />{r.flags && <div style={{ fontSize: 11, color: "#b91c1c" }}>{r.flags}</div>}</td>
              <td style={{ whiteSpace: "nowrap", fontSize: 12 }}>{r.state === "ALLOCATED" ? `${dshort(r.startDate)} - ${dshort(r.endDate)}` : "-"}{r.finishesWithinMonth === "LATE" && <span className="pl-pill red" style={{ marginLeft: 4 }}>LATE</span>}</td>
              <td><MachineSelect doc={doc} order={r} disabled={!canChangeMachines} onPick={m => changeMachine(r.poNumber, m, freeze)} /></td>
            </tr>;
          })}
          {view.length === 0 && <tr><td colSpan={13} style={{ textAlign: "center", padding: 28, color: "#78857f" }}>No orders match the filters.</td></tr>}
        </tbody>
      </table>
    </div>
    <div className="pl-toolbar" style={{ marginTop: 10 }}>
      <button className="pl-btn small" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>Previous</button>
      <span style={{ fontSize: 12.5 }}>Page {Math.min(page, pages - 1) + 1} of {pages}</span>
      <button className="pl-btn small" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)}>Next</button>
    </div>

    <div className="pl-card" style={{ marginTop: 20 }}>
      <h3>Machine-wise summary - all {comp.final.machineLoad.length} machines</h3>
      <p className="pl-sub-t">Capacity = days x 16 h x efficiency. Utilization above {pct(doc.params.overloadThreshold, 0)} is OVERLOAD; below any orders is IDLE.</p>
      <div className="pl-tablewrap" style={{ maxHeight: 520 }}>
        <table className="pl-table">
          <thead><tr><th>Machine</th><th>Gauge</th><th className="num">Hours / day</th><th className="num">Assigned orders</th><th className="num">Allocated qty (m)</th><th className="num">Planned capacity (h)</th><th className="num">Load (h)</th><th className="num">Available capacity (h)</th><th>Utilization</th><th>Status</th></tr></thead>
          <tbody>{comp.final.machineLoad.map(m => <tr key={m.machineNo}>
            <td><b>{m.machineNo}</b> <small style={{ color: "#78857f" }}>{m.group}</small></td><td><GaugePill gauge={m.gauge} /></td>
            <td className="num"><span className={`pl-pill ${m.workingHours === 24 ? "violet" : "grey"}`}>{m.workingHours} h</span></td><td className="num">{m.orders}</td><td className="num">{n0(m.allocatedQty)}</td><td className="num">{n1(m.capacityHours)}</td><td className="num">{n1(m.loadHours)}</td><td className="num">{n1(m.idleHours)}</td>
            <td style={{ minWidth: 150 }}><div style={{ display: "flex", gap: 8, alignItems: "center" }}><div style={{ flex: 1 }}><Meter value={m.utilization} tone={loadTone(m.flag)} /></div><span style={{ width: 48, textAlign: "right" }}>{pct(m.utilization)}</span></div></td>
            <td><FlagPill flag={m.flag === "IDLE - no orders" ? "IDLE" : m.flag} /></td>
          </tr>)}</tbody>
        </table>
      </div>
    </div>
  </>;
}
