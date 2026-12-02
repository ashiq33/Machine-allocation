import { useMemo, useState } from "react";
import { Download, Trash2 } from "lucide-react";
import { usePlan } from "../PlanContext";
import { ChangeBar, GaugePill, Kpi, MachineSelect, Meter, PlanGate, PlanHeader, StatusPill, Title, dshort, n0, n1, pct } from "../ui";
import { GanttChart, GanttLegend } from "../GanttChart";
import type { GanttView } from "../GanttChart";
import { usePersistentState } from "../usePersistent";
import { buildGantt } from "../../lib/planning/plan";
import { todayIso } from "../../lib/planning/dates";
import { drawGanttCanvas, downloadGanttPdf, downloadGanttPng } from "../../lib/planning/export";

const BASE: Record<GanttView, number> = { daily: 42, weekly: 22, monthly: 11 };

export default function GanttPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function Inner({ doc, comp }: { doc: NonNullable<ReturnType<typeof usePlan>["doc"]>; comp: NonNullable<ReturnType<typeof usePlan>["comp"]> }) {
  const { changeMachine, setSchedule, setPriority, reorder, addConfirmation, removeConfirmation, canChangeMachines, role, addMachineDowntime, deleteDowntime, setNotice } = usePlan();
  // chart settings live outside the page component, so they are still there when you come back from another sidebar section
  const [view, setView] = usePersistentState<GanttView>("wk-ui:gantt:view", "daily");
  const [zoom, setZoom] = usePersistentState("wk-ui:gantt:zoom", 1);
  const [gauge, setGauge] = usePersistentState("wk-ui:gantt:gauge", "all");
  const [machine, setMachine] = usePersistentState("wk-ui:gantt:machine", "all");
  const [search, setSearch] = usePersistentState("wk-ui:gantt:search", "");
  const [showCompleted, setShowCompleted] = usePersistentState("wk-ui:gantt:showCompleted", true);
  const [collapsed, setCollapsed] = usePersistentState<string[]>("wk-ui:gantt:collapsed", []);
  const [sel, setSel] = usePersistentState<string | null>("wk-ui:gantt:sel", null);
  const [freeze, setFreeze] = usePersistentState("wk-ui:gantt:freeze", true);
  const [dStart, setDStart] = useState("");
  const [dEnd, setDEnd] = useState("");
  const [dMachine, setDMachine] = useState("");
  const [dReason, setDReason] = useState("");
  const [ds, setDs] = useState("");
  const [de, setDe] = useState("");
  const [cq, setCq] = useState("");
  const [cd, setCd] = useState(todayIso());
  const [cn, setCn] = useState("");
  const today = todayIso();
  const data = useMemo(() => buildGantt(doc, comp, today), [doc, comp, today]);
  const machineNos = useMemo(() => doc.machines.filter(m => (gauge === "all" || m.gauge === gauge) && (machine === "all" || String(m.machineNo) === machine)).map(m => m.machineNo), [doc.machines, gauge, machine]);
  const order = sel ? comp.final.orders.find(r => r.poNumber === sel) ?? null : null;
  const job = sel ? data.jobs.find(j => j.poNumber === sel) ?? null : null;
  const po = sel ? doc.orders.find(o => o.poNumber === sel) ?? null : null;
  const dw = Math.max(4, Math.round(BASE[view] * zoom));
  const canDowntime = role === "admin" || role === "boss";
  const delayed = data.jobs.filter(j => j.kind === "delayed").length;
  const mine = order ? doc.manualConfirmations.filter(m => m.poNumber === order.poNumber) : [];

  const pick = (poNumber: string) => {
    setSel(poNumber);
    const j = data.jobs.find(x => x.poNumber === poNumber);
    setDs(j ? j.start : ""); setDe(j ? j.end : "");
  };
  const toggleMachine = (no: number) => setCollapsed(c => (c.indexOf(String(no)) >= 0 ? c.filter(x => x !== String(no)) : [...c, String(no)]));
  const exportImage = (kind: "png" | "pdf") => {
    try {
      const canvas = drawGanttCanvas(doc, comp, data, { dayWidth: Math.max(12, dw), rowHeight: 28, machineNos });
      const name = `Gantt_${doc.planMonth.slice(0, 7)}`;
      if (kind === "png") downloadGanttPng(canvas, name + ".png"); else downloadGanttPdf(canvas, name + ".pdf");
    } catch (e) { setNotice({ kind: "error", text: `Gantt export failed: ${e instanceof Error ? e.message : String(e)}` }); }
  };

  return <>
    <Title title="Gantt Chart - Production Timeline" subtitle="One row per order, grouped by machine. The bar shows the planned run; its lighter part is the real completed share (confirmed production / order quantity). Click an order to see everything and edit it."
      action={<><button className="pl-btn" onClick={() => exportImage("png")}><Download size={15} />PNG</button><button className="pl-btn" onClick={() => exportImage("pdf")}><Download size={15} />PDF</button></>} />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Scheduled orders" value={n0(data.jobs.filter(j => j.kind !== "completed").length)} />
      <Kpi label="Completed (actual)" value={n0(data.jobs.filter(j => j.kind === "completed").length)} tone="good" />
      <Kpi label="Delayed" value={n0(delayed)} tone={delayed ? "bad" : "good"} sub="past planned end, qty remaining" />
      <Kpi label="Conflicts" value={n0(data.conflicts.length)} tone={data.conflicts.length ? "bad" : "good"} sub="overlaps and downtime" />
      <Kpi label="Unallocated" value={n0(data.unallocated.length)} tone={data.unallocated.length ? "bad" : "good"} />
    </div>
    <ChangeBar />
    <div className="pl-toolbar">
      <div className="pl-tabs" style={{ margin: 0, border: 0 }}>
        {(["daily", "weekly", "monthly"] as GanttView[]).map(v => <button key={v} className={`pl-tab ${view === v ? "active" : ""}`} onClick={() => setView(v)}>{v === "daily" ? "Day" : v === "weekly" ? "Week" : "Month"}</button>)}
      </div>
      <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>Zoom <input type="range" min={0.4} max={3} step={0.05} value={zoom} onChange={e => setZoom(Number(e.target.value))} style={{ width: 130 }} /> {Math.round(zoom * 100)}%</label>
      <select className="pl-select" value={gauge} onChange={e => { setGauge(e.target.value); setMachine("all"); }}><option value="all">All gauges</option>{Array.from(new Set(doc.machines.map(m => m.gauge))).sort().map(g => <option key={g}>{g}</option>)}</select>
      <select className="pl-select" value={machine} onChange={e => setMachine(e.target.value)}><option value="all">All machines</option>{doc.machines.filter(m => gauge === "all" || m.gauge === gauge).map(m => <option key={m.machineNo} value={m.machineNo}>{m.machineNo}</option>)}</select>
      <input className="pl-input" placeholder="Search PO / description" value={search} onChange={e => setSearch(e.target.value)} style={{ width: 170 }} />
      <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={showCompleted} onChange={e => setShowCompleted(e.target.checked)} /> Show completed</label>
      <button className="pl-btn small" onClick={() => setCollapsed(collapsed.length ? [] : doc.machines.map(m => String(m.machineNo)))}>{collapsed.length ? "Expand all" : "Collapse all"}</button>
    </div>

    <div className="pl-grid" style={{ gridTemplateColumns: order ? "minmax(0,1fr) 340px" : "minmax(0,1fr)", alignItems: "start" }}>
      <div style={{ minWidth: 0 }}>
        <GanttChart doc={doc} comp={comp} data={data} today={today} dayWidth={dw} view={view} machineNos={machineNos} search={search} showCompleted={showCompleted}
          selected={sel} collapsed={collapsed} onToggleMachine={toggleMachine} onSelect={pick} />
        <GanttLegend />
      </div>
      {order && <div className="pl-card gt-side">
        <div style={{ display: "flex", justifyContent: "space-between" }}><h3>PO {order.poNumber}</h3><button className="pl-btn small" onClick={() => setSel(null)}>Close</button></div>
        <p className="pl-sub-t">{order.description}</p>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}><GaugePill gauge={order.gauge} /><StatusPill status={order.status} />{job?.kind === "delayed" && <span className="pl-pill red">DELAYED</span>}{job?.conflict && <span className="pl-pill red">CONFLICT</span>}{job?.overrunsMonth && <span className="pl-pill amber">after month end</span>}</div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}><div style={{ flex: 1 }}><Meter value={job ? job.percent : 0} /></div><b>{pct(job ? job.percent : 0, 0)}</b></div>
        <table className="pl-table" style={{ marginBottom: 10 }}><tbody>
          <tr><td>Machine</td><td className="num">{order.machineNo ?? "-"}</td></tr>
          <tr><td>Planned start</td><td className="num">{job ? dshort(job.start) : "-"}</td></tr><tr><td>Planned end</td><td className="num">{job ? dshort(job.end) : "-"}</td></tr>
          <tr><td>Planned production</td><td className="num">{n0(order.qty)} m</td></tr><tr><td>Completed</td><td className="num">{n0(order.confirmedQty)} m</td></tr>
          <tr><td>Remaining</td><td className="num">{n0(order.remainingQty)} m</td></tr><tr><td>Run time (remaining)</td><td className="num">{n1(order.runHours)} h</td></tr>
          {job?.actualStart && <tr><td>Production dates</td><td className="num">{dshort(job.actualStart)} - {dshort(job.actualEnd)}</td></tr>}
        </tbody></table>

        <label className="pl-label-f">Update production progress</label>
        <div style={{ display: "flex", gap: 6 }}><input className="pl-input" style={{ width: 110 }} type="number" min={0} placeholder="metres" value={cq} onChange={e => setCq(e.target.value)} /><input className="pl-input" type="date" value={cd} onChange={e => setCd(e.target.value)} /></div>
        <input className="pl-input" style={{ width: "100%", marginTop: 6 }} placeholder="Note (optional)" value={cn} onChange={e => setCn(e.target.value)} />
        <button className="pl-btn small primary" style={{ margin: "6px 0 8px" }} disabled={!canChangeMachines || !cq || order.status === "Completed"} onClick={() => { if (addConfirmation({ poNumber: order.poNumber, qty: Number(cq), prodDate: cd || null, machineNo: order.machineNo, note: cn })) { setCq(""); setCn(""); } }}>Add production confirmation</button>
        {mine.map(m => <div key={m.id} className="pl-issue" style={{ alignItems: "center", padding: "3px 0" }}><b style={{ width: 70 }}>{n0(m.qty)} m</b><span style={{ flex: 1, fontSize: 12 }}>{m.prodDate ?? ""} {m.note}</span><button className="pl-btn small danger" onClick={() => removeConfirmation(m.id)}><Trash2 size={12} /></button></div>)}

        {order.state === "ALLOCATED" && <>
          <label className="pl-label-f" style={{ marginTop: 10 }}>Move to machine</label>
          <MachineSelect doc={doc} order={order} disabled={!canChangeMachines} onPick={m => changeMachine(order.poNumber, m, freeze)} />
          <label style={{ display: "block", fontSize: 12, margin: "6px 0 10px" }}><input type="checkbox" checked={freeze} onChange={e => setFreeze(e.target.checked)} /> Keep other orders fixed</label>
          <label className="pl-label-f">Planned start / end (manual dates)</label>
          <div style={{ display: "flex", gap: 6 }}><input className="pl-input" type="date" value={ds} onChange={e => setDs(e.target.value)} /><input className="pl-input" type="date" value={de} onChange={e => setDe(e.target.value)} /></div>
          <div className="pl-toolbar" style={{ margin: "8px 0" }}>
            <button className="pl-btn small primary" disabled={!canChangeMachines} onClick={() => setSchedule(order.poNumber, ds || null, de || null)}>Apply dates</button>
            <button className="pl-btn small" disabled={!canChangeMachines || !(po?.schedStart || po?.schedEnd)} onClick={() => setSchedule(order.poNumber, null, null)}>Clear manual dates</button>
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
        {order.state === "COMPLETED" && <p style={{ fontSize: 12.5, color: "#065f46" }}>Completed - shown with its real production dates and released from the machine.</p>}
        {order.state === "UNALLOCATED" && <p style={{ fontSize: 12.5, color: "#b91c1c" }}>Not allocated: {order.flags || "no eligible machine"}.</p>}
      </div>}
    </div>

    {data.conflicts.length > 0 && <div className="pl-card" style={{ marginTop: 16, borderColor: "#fecaca" }}>
      <h3>Machine conflicts ({data.conflicts.length})</h3>
      {data.conflicts.slice(0, 20).map((c, i) => <div key={i} className="pl-issue">{c}</div>)}
    </div>}

    <div className="pl-card" style={{ marginTop: 16 }}>
      <h3>Machine availability / downtime</h3>
      <p className="pl-sub-t">Downtime is shown as hatched blocks on the machine row and flagged when a job overlaps it.</p>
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
