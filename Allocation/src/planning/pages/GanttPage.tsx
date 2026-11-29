import { useMemo, useState } from "react";
import { Download, Minus, Plus, Trash2 } from "lucide-react";
import { usePlan } from "../PlanContext";
import { ChangeBar, GaugePill, Kpi, MachineSelect, PlanGate, PlanHeader, StatusPill, Title, dshort, n0, n1 } from "../ui";
import { GanttChart, GanttLegend } from "../GanttChart";
import type { GanttView } from "../GanttChart";
import { buildGantt } from "../../lib/planning/plan";
import { todayIso } from "../../lib/planning/dates";
import { drawGanttCanvas, downloadGanttPdf, downloadGanttPng } from "../../lib/planning/export";

const BASE: Record<GanttView, number> = { daily: 42, weekly: 22, monthly: 11 };

export default function GanttPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function Inner({ doc, comp }: { doc: NonNullable<ReturnType<typeof usePlan>["doc"]>; comp: NonNullable<ReturnType<typeof usePlan>["comp"]> }) {
  const { changeMachine, setSchedule, setPriority, reorder, canChangeMachines, role, addMachineDowntime, deleteDowntime, setNotice } = usePlan();
  const [view, setView] = useState<GanttView>("daily");
  const [zoom, setZoom] = useState(1);
  const [gauge, setGauge] = useState("all");
  const [machine, setMachine] = useState("all");
  const [search, setSearch] = useState("");
  const [showCompleted, setShowCompleted] = useState(true);
  const [sel, setSel] = useState<string | null>(null);
  const [freeze, setFreeze] = useState(true);
  const [dStart, setDStart] = useState("");
  const [dEnd, setDEnd] = useState("");
  const [dMachine, setDMachine] = useState("");
  const [dReason, setDReason] = useState("");
  const today = todayIso();
  const data = useMemo(() => buildGantt(doc, comp, today), [doc, comp, today]);
  const machineNos = useMemo(() => doc.machines.filter(m => (gauge === "all" || m.gauge === gauge) && (machine === "all" || String(m.machineNo) === machine)).map(m => m.machineNo), [doc.machines, gauge, machine]);
  const order = sel ? comp.final.orders.find(r => r.poNumber === sel) ?? null : null;
  const job = sel ? data.jobs.find(j => j.poNumber === sel) ?? null : null;
  const po = sel ? doc.orders.find(o => o.poNumber === sel) ?? null : null;
  const [ds, setDs] = useState("");
  const [de, setDe] = useState("");
  const dw = Math.max(5, Math.round(BASE[view] * zoom));
  const canDowntime = role === "admin" || role === "boss";
  const late = data.jobs.filter(j => j.kind === "delayed").length;

  const pick = (poNumber: string) => {
    setSel(poNumber);
    const j = data.jobs.find(x => x.poNumber === poNumber);
    setDs(j ? j.start : ""); setDe(j ? j.end : "");
  };
  const exportImage = (kind: "png" | "pdf") => {
    try {
      const canvas = drawGanttCanvas(doc, comp, data, { dayWidth: Math.max(12, dw), rowHeight: 28, machineNos });
      const name = `Gantt_${doc.planMonth.slice(0, 7)}`;
      if (kind === "png") downloadGanttPng(canvas, name + ".png"); else downloadGanttPdf(canvas, name + ".pdf");
    } catch (e) { setNotice({ kind: "error", text: `Gantt export failed: ${e instanceof Error ? e.message : String(e)}` }); }
  };

  return <>
    <Title title="Gantt Chart - Production Scheduling" subtitle="Built from the allocation: each bar is the remaining run of a PO on its machine. Click a bar to move it to another machine, change its dates or priority, or reorder it. Hover a bar for details."
      action={<><button className="pl-btn" onClick={() => exportImage("png")}><Download size={15} />PNG</button><button className="pl-btn" onClick={() => exportImage("pdf")}><Download size={15} />PDF</button></>} />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Scheduled jobs" value={n0(data.jobs.filter(j => j.kind !== "completed").length)} />
      <Kpi label="Completed (actual)" value={n0(data.jobs.filter(j => j.kind === "completed").length)} tone="good" />
      <Kpi label="Delayed / after month end" value={n0(late)} tone={late ? "bad" : "good"} />
      <Kpi label="Conflicts" value={n0(data.conflicts.length)} tone={data.conflicts.length ? "bad" : "good"} sub="overlaps and downtime" />
      <Kpi label="Unallocated" value={n0(data.unallocated.length)} tone={data.unallocated.length ? "bad" : "good"} />
    </div>
    <ChangeBar />
    <div className="pl-toolbar">
      <div className="pl-tabs" style={{ margin: 0, border: 0 }}>
        {(["daily", "weekly", "monthly"] as GanttView[]).map(v => <button key={v} className={`pl-tab ${view === v ? "active" : ""}`} onClick={() => setView(v)}>{v[0].toUpperCase() + v.slice(1)}</button>)}
      </div>
      <button className="pl-btn small" onClick={() => setZoom(z => Math.max(0.4, z / 1.25))} title="Zoom out"><Minus size={14} /></button>
      <span style={{ fontSize: 12 }}>{Math.round(zoom * 100)}%</span>
      <button className="pl-btn small" onClick={() => setZoom(z => Math.min(3, z * 1.25))} title="Zoom in"><Plus size={14} /></button>
      <select className="pl-select" value={gauge} onChange={e => { setGauge(e.target.value); setMachine("all"); }}><option value="all">All gauges</option>{Array.from(new Set(doc.machines.map(m => m.gauge))).sort().map(g => <option key={g}>{g}</option>)}</select>
      <select className="pl-select" value={machine} onChange={e => setMachine(e.target.value)}><option value="all">All machines</option>{doc.machines.filter(m => gauge === "all" || m.gauge === gauge).map(m => <option key={m.machineNo} value={m.machineNo}>{m.machineNo}</option>)}</select>
      <input className="pl-input" placeholder="Search PO" value={search} onChange={e => setSearch(e.target.value)} style={{ width: 150 }} />
      <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={showCompleted} onChange={e => setShowCompleted(e.target.checked)} /> Show completed</label>
    </div>

    <div className="pl-grid" style={{ gridTemplateColumns: order ? "minmax(0,1fr) 330px" : "minmax(0,1fr)", alignItems: "start" }}>
      <div style={{ minWidth: 0 }}>
        <GanttChart doc={doc} comp={comp} data={data} today={today} dayWidth={dw} view={view} machineNos={machineNos} search={search} showCompleted={showCompleted} selected={sel} onSelect={pick} />
        <GanttLegend />
      </div>
      {order && <div className="pl-card gt-side">
        <div style={{ display: "flex", justifyContent: "space-between" }}><h3>PO {order.poNumber}</h3><button className="pl-btn small" onClick={() => setSel(null)}>Close</button></div>
        <p className="pl-sub-t">{order.description}</p>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}><GaugePill gauge={order.gauge} /><StatusPill status={order.status} />{job?.conflict && <span className="pl-pill red">CONFLICT</span>}{job?.kind === "delayed" && <span className="pl-pill red">DELAYED</span>}</div>
        <table className="pl-table" style={{ marginBottom: 10 }}><tbody>
          <tr><td>Order qty</td><td className="num">{n0(order.qty)} m</td></tr><tr><td>Produced</td><td className="num">{n0(order.confirmedQty)} m ({job ? (job.percent * 100).toFixed(0) : 0}%)</td></tr>
          <tr><td>Remaining</td><td className="num">{n0(order.remainingQty)} m</td></tr><tr><td>Run time</td><td className="num">{n1(order.runHours)} h</td></tr>
          <tr><td>Machine</td><td className="num">{order.machineNo ?? "-"}</td></tr><tr><td>Dates</td><td className="num">{job ? `${dshort(job.start)} - ${dshort(job.end)}` : "-"}</td></tr>
        </tbody></table>
        {order.state === "ALLOCATED" && <>
          <label className="pl-label-f">Move to machine</label>
          <MachineSelect doc={doc} order={order} disabled={!canChangeMachines} onPick={m => changeMachine(order.poNumber, m, freeze)} />
          <label style={{ display: "block", fontSize: 12, margin: "6px 0 10px" }}><input type="checkbox" checked={freeze} onChange={e => setFreeze(e.target.checked)} /> Keep other orders fixed</label>
          <label className="pl-label-f">Planned start / end (manual dates)</label>
          <div style={{ display: "flex", gap: 6 }}><input className="pl-input" type="date" value={ds} onChange={e => setDs(e.target.value)} /><input className="pl-input" type="date" value={de} onChange={e => setDe(e.target.value)} /></div>
          <div className="pl-toolbar" style={{ margin: "8px 0" }}>
            <button className="pl-btn small primary" disabled={!canChangeMachines} onClick={() => setSchedule(order.poNumber, ds || null, de || null)}>Apply dates</button>
            <button className="pl-btn small" disabled={!canChangeMachines || !(po?.schedStart || po?.schedEnd)} onClick={() => { setSchedule(order.poNumber, null, null); }}>Clear manual dates</button>
          </div>
          <label className="pl-label-f">Priority</label>
          <select className="pl-select" disabled={!canChangeMachines} value={po?.priority ?? ""} onChange={e => setPriority(order.poNumber, e.target.value === "" ? null : Number(e.target.value))}>
            <option value="">Default (2 - normal)</option><option value="1">1 - Urgent (runs first)</option><option value="2">2 - Normal</option><option value="3">3 - Low</option>
          </select>
          <div className="pl-toolbar" style={{ margin: "10px 0 0" }}>
            <button className="pl-btn small" disabled={!canChangeMachines} onClick={() => reorder(order.poNumber, -1)}>Run earlier</button>
            <button className="pl-btn small" disabled={!canChangeMachines} onClick={() => reorder(order.poNumber, 1)}>Run later</button>
          </div>
        </>}
        {order.state === "COMPLETED" && <p style={{ fontSize: 12.5, color: "#065f46" }}>Completed - shown with the actual production dates and released from its machine.</p>}
      </div>}
    </div>

    {data.conflicts.length > 0 && <div className="pl-card" style={{ marginTop: 16, borderColor: "#fecaca" }}>
      <h3>Machine conflicts ({data.conflicts.length})</h3>
      {data.conflicts.slice(0, 20).map((c, i) => <div key={i} className="pl-issue">{c}</div>)}
    </div>}

    <div className="pl-card" style={{ marginTop: 16 }}>
      <h3>Machine availability / downtime</h3>
      <p className="pl-sub-t">Downtime is shown as hatched blocks on the chart and flagged when a job overlaps it. Free time per machine is on the Machine Allocation page.</p>
      {doc.downtime.length === 0 && <p style={{ fontSize: 13, color: "#78857f" }}>No downtime recorded.</p>}
      {doc.downtime.map(d => <div key={d.id} className="pl-issue"><b style={{ width: 70 }}>{d.machineNo}</b><span style={{ flex: 1 }}>{d.start} to {d.end} {d.reason && `- ${d.reason}`}</span>{canDowntime && <button className="pl-btn small danger" onClick={() => void deleteDowntime(d.id)}><Trash2 size={13} /></button>}</div>)}
      {canDowntime && <div className="pl-toolbar" style={{ marginTop: 10 }}>
        <select className="pl-select" value={dMachine} onChange={e => setDMachine(e.target.value)}><option value="">Machine...</option>{doc.machines.map(m => <option key={m.machineNo} value={m.machineNo}>{m.machineNo}</option>)}</select>
        <input className="pl-input" type="date" value={dStart} onChange={e => setDStart(e.target.value)} /><input className="pl-input" type="date" value={dEnd} onChange={e => setDEnd(e.target.value)} />
        <input className="pl-input" placeholder="Reason (maintenance...)" value={dReason} onChange={e => setDReason(e.target.value)} />
        <button className="pl-btn primary" disabled={!dMachine || !dStart || !dEnd || dEnd < dStart} onClick={() => { void addMachineDowntime(Number(dMachine), dStart, dEnd, dReason); setDStart(""); setDEnd(""); setDReason(""); }}>Add downtime</button>
      </div>}
    </div>
  </>;
}
