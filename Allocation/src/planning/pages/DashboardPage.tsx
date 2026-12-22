import { useMemo } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PlanGate, PlanHeader, Kpi, Title, n0, pct } from "../ui";
import { GanttChart, GanttLegend } from "../GanttChart";
import { buildGantt } from "../../lib/planning/plan";
import { todayIso } from "../../lib/planning/dates";

const TEAL = "#2DD4BF";
const AMBER = "#FBBF24";
const GREEN = "#34D399";
const RED = "#FB7185";
const GREY = "#94B8A8";
const GAUGE_COLORS = ["#34D399", "#2DD4BF", "#FBBF24", "#6EE7B7", "#A7F3D0"];

const GRID_STROKE = "rgba(52, 211, 153, 0.16)";
const AXIS_STROKE = "#BCE3D4";
const TOOLTIP_STYLE = {
  backgroundColor: "#07140F",
  border: "1px solid rgba(52, 211, 153, 0.45)",
  borderRadius: 8,
  color: "#F4FFF9",
  fontSize: 12,
};
const TOOLTIP_ITEM = { color: "#F4FFF9" };
const TOOLTIP_LABEL = { color: "#6EE7B7", fontWeight: 700 };

const normGauge = (s?: string | null) => String(s ?? "").trim().toUpperCase();

function formatSharePct(fraction?: number): string {
  const p = (fraction ?? 0) * 100;
  if (p <= 0) return "0%";
  if (p < 1) return `${p.toFixed(2)}%`;
  if (p < 10) return `${p.toFixed(1)}%`;
  return `${p.toFixed(0)}%`;
}

export default function DashboardPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function Inner({ doc, comp }: { doc: NonNullable<ReturnType<typeof import("../PlanContext").usePlan>["doc"]>; comp: NonNullable<ReturnType<typeof import("../PlanContext").usePlan>["comp"]> }) {
  const t = comp.final.totals;
  const today = todayIso();
  const gantt = useMemo(() => buildGantt(doc, comp, today), [doc, comp, today]);

  const prodBreakdown = useMemo(() => {
    let completedQty = 0;
    let completedPos = 0;
    let runningQty = 0;
    let runningPos = 0;
    let notStartedPos = 0;
    comp.final.orders.forEach(r => {
      if (r.status === "Completed") {
        completedQty += r.confirmedQty ?? 0;
        completedPos += 1;
      } else if (r.status === "In progress") {
        runningQty += r.confirmedQty ?? 0;
        runningPos += 1;
      } else {
        notStartedPos += 1;
      }
    });
    const totalProduced = completedQty + runningQty;
    return { completedQty, completedPos, runningQty, runningPos, notStartedPos, totalProduced };
  }, [comp.final.orders]);

  const producedByMachine = useMemo(() => {
    const m = new Map<number, number>();
    comp.rolls.forEach(r => { if (r.poNumber !== "" && r.machineNo !== null) m.set(r.machineNo, (m.get(r.machineNo) ?? 0) + r.mtrs); });
    return m;
  }, [comp.rolls]);

  const machineData = comp.final.machineLoad.map(m => ({
    machine: String(m.machineNo), utilization: Math.round(m.utilization * 1000) / 10, produced: Math.round(producedByMachine.get(m.machineNo) ?? 0), remaining: Math.round(m.allocatedQty), flag: m.flag
  }));

  const gaugeData = useMemo(() => {
    const machineGauge = new Map<number, string>();
    comp.final.machineLoad.forEach(m => machineGauge.set(m.machineNo, normGauge(m.gauge)));

    return comp.final.gaugeSummary
      .filter(g => g.orders > 0 || g.demandHours > 0)
      .map(g => {
        const targetGauge = normGauge(g.gauge);
        const matchingOrders = comp.final.orders.filter(r => {
          const orderGauge = normGauge(r.gauge);
          const assignedMachine = r.machineNo ?? r.lockedMachine;
          const allocGauge = assignedMachine !== null && assignedMachine !== undefined ? machineGauge.get(assignedMachine) : "";
          return orderGauge === targetGauge || allocGauge === targetGauge;
        });
        const qty = matchingOrders.reduce((s, r) => s + (r.qty ?? r.remainingQty ?? 0), 0);
        return {
          name: g.gauge,
          value: Math.round(qty),
          hours: Math.round(g.demandHours),
          orders: g.orders,
        };
      })
      .filter(d => d.value > 0 || d.hours > 0);
  }, [comp.final.gaugeSummary, comp.final.machineLoad, comp.final.orders]);

  const statusData = [
    { name: "Completed", value: t.completed, color: GREEN }, { name: "In progress", value: t.inProgress, color: AMBER },
    { name: "Not started", value: t.notStarted, color: GREY }, { name: "Unallocated", value: t.unallocated, color: RED }
  ].filter(x => x.value > 0);
  const daily = useMemo(() => {
    const m = new Map<string, number>();
    comp.rolls.forEach(r => { if (r.prodDate && r.poNumber !== "") m.set(r.prodDate, (m.get(r.prodDate) ?? 0) + r.mtrs); });
    return Array.from(m.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, v]) => ({ date: d.slice(8, 10), produced: Math.round(v) }));
  }, [comp.rolls]);
  const planVsActual = [
    { name: "Order qty", value: Math.round(t.totalOrderQty), color: "#10B981" },
    { name: "Planned", value: Math.round(t.totalAllocatedQty), color: TEAL },
    { name: "Completed", value: Math.round(prodBreakdown.completedQty), color: "#34D399" },
    { name: "Running", value: Math.round(prodBreakdown.runningQty), color: AMBER },
    { name: "Total prod.", value: Math.round(prodBreakdown.totalProduced), color: "#6EE7B7" },
    { name: "Remaining", value: Math.round(t.totalRemainingQty), color: GREY },
  ];

  return <>
    <Title title="Production Dashboard" subtitle="All figures come from the uploaded orders, the production confirmations and the machine allocation. Nothing here is sample data."
      action={<Link className="pl-btn" to="/planning/gantt">Open full Gantt</Link>} />
    <PlanHeader />
    <div className="pl-kpis" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(195px, 1fr))" }}>
      <Kpi label="Monthly order qty (m)" value={n0(t.totalOrderQty)} sub={`${t.poCount} POs`} />
      <Kpi label="Planned production (m)" value={n0(t.totalAllocatedQty)} sub="allocated to machines" />
      <Kpi label="Completed production (m)" value={n0(prodBreakdown.completedQty)} tone="good" sub={`${prodBreakdown.completedPos} completed POs · ${pct(t.totalOrderQty ? prodBreakdown.completedQty / t.totalOrderQty : 0)}`} />
      <Kpi label="Running production (m)" value={n0(prodBreakdown.runningQty)} tone="warn" sub={`${prodBreakdown.runningPos} running POs · ${pct(t.totalOrderQty ? prodBreakdown.runningQty / t.totalOrderQty : 0)}`} />
      <Kpi label="Total production (m)" value={n0(prodBreakdown.totalProduced)} tone="good" sub={`Completed + running (${pct(t.totalOrderQty ? prodBreakdown.totalProduced / t.totalOrderQty : 0)})`} />
      <Kpi label="Remaining (m)" value={n0(t.totalRemainingQty)} sub={pct(t.totalOrderQty ? t.totalRemainingQty / t.totalOrderQty : 0) + " remaining"} />
      <Kpi label="Machine utilization" value={pct(t.utilization)} tone={t.utilization > 1 ? "bad" : undefined} sub={`${n0(t.totalLoadHours)} of ${n0(t.totalCapacityHours)} h`} />
      <Kpi label="Completed / pending" value={`${t.completed} / ${t.poCount - t.completed}`} sub={`${prodBreakdown.runningPos} running · ${prodBreakdown.notStartedPos} not started`} />
    </div>

    <div className="pl-card" style={{ marginBottom: 16 }}>
      <h3>Gantt chart - machine schedule</h3>
      <p className="pl-sub-t">Remaining production per machine for the month. Click through to the full Gantt page to edit.</p>
      <GanttChart doc={doc} comp={comp} data={gantt} today={today} dayWidth={16} rowHeight={26} view="daily" compact />
      <GanttLegend />
    </div>

    <div className="pl-grid pl-g2">
      <div className="pl-card"><h3>Order vs planned vs production (m)</h3><p className="pl-sub-t">Completed + Running = Total production confirmed.</p>
        <div style={{ height: 260 }}><ResponsiveContainer width="100%" height="100%"><BarChart data={planVsActual}><CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} /><XAxis dataKey="name" fontSize={11} stroke={AXIS_STROKE} tick={{ fill: AXIS_STROKE }} /><YAxis fontSize={11} stroke={AXIS_STROKE} tick={{ fill: AXIS_STROKE }} /><Tooltip contentStyle={TOOLTIP_STYLE} itemStyle={TOOLTIP_ITEM} labelStyle={TOOLTIP_LABEL} formatter={(v: unknown) => Number(v).toLocaleString()} />
          <Bar dataKey="value" radius={[6, 6, 0, 0]}>{planVsActual.map((d, i) => <Cell key={i} fill={d.color} />)}</Bar></BarChart></ResponsiveContainer></div></div>
      <div className="pl-card"><h3>Machine utilization (%)</h3><p className="pl-sub-t">Red = overloaded, amber = near limit, grey = idle.</p>
        <div style={{ height: 260 }}><ResponsiveContainer width="100%" height="100%"><BarChart data={machineData}><CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} /><XAxis dataKey="machine" fontSize={10} stroke={AXIS_STROKE} tick={{ fill: AXIS_STROKE }} /><YAxis fontSize={11} stroke={AXIS_STROKE} tick={{ fill: AXIS_STROKE }} domain={[0, (max: number) => Math.max(100, Math.ceil(max / 10) * 10)]} /><Tooltip contentStyle={TOOLTIP_STYLE} itemStyle={TOOLTIP_ITEM} labelStyle={TOOLTIP_LABEL} formatter={(v: unknown) => `${Number(v)}%`} />
          <Bar dataKey="utilization" radius={[5, 5, 0, 0]}>{machineData.map((d, i) => <Cell key={i} fill={d.flag === "OVERLOAD" ? RED : d.flag === "NEAR LIMIT" ? AMBER : d.flag.startsWith("IDLE") ? GREY : GREEN} />)}</Bar></BarChart></ResponsiveContainer></div></div>
      <div className="pl-card"><h3>Machine-wise allocation (m)</h3><p className="pl-sub-t">Produced so far vs remaining allocated.</p>
        <div style={{ height: 270 }}><ResponsiveContainer width="100%" height="100%"><BarChart data={machineData}><CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} /><XAxis dataKey="machine" fontSize={10} stroke={AXIS_STROKE} tick={{ fill: AXIS_STROKE }} /><YAxis fontSize={11} stroke={AXIS_STROKE} tick={{ fill: AXIS_STROKE }} /><Tooltip contentStyle={TOOLTIP_STYLE} itemStyle={TOOLTIP_ITEM} labelStyle={TOOLTIP_LABEL} formatter={(v: unknown) => Number(v).toLocaleString()} /><Legend />
          <Bar dataKey="produced" stackId="a" fill={GREEN} name="Produced" /><Bar dataKey="remaining" stackId="a" fill={TEAL} name="Remaining (allocated)" /></BarChart></ResponsiveContainer></div></div>
      <div className="pl-card"><h3>Gauge-wise production distribution</h3><p className="pl-sub-t">Share of order quantity by gauge.</p>
        <div style={{ height: 270 }}><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={gaugeData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={95} paddingAngle={2} minAngle={4} label={(e: { name?: string; percent?: number }) => `${e.name ?? ""} ${formatSharePct(e.percent)}`}>{gaugeData.map((_, i) => <Cell key={i} fill={GAUGE_COLORS[i % GAUGE_COLORS.length]} />)}</Pie><Tooltip contentStyle={TOOLTIP_STYLE} itemStyle={TOOLTIP_ITEM} labelStyle={TOOLTIP_LABEL} formatter={(v: unknown, _name: unknown, props: { payload?: { hours?: number; orders?: number } }) => [`${Number(v).toLocaleString()} m (${props?.payload?.orders ?? 0} POs · ${props?.payload?.hours ?? 0} h)`, "Order Qty"]} /><Legend /></PieChart></ResponsiveContainer></div></div>
      <div className="pl-card"><h3>Completed vs pending orders</h3><p className="pl-sub-t">By order status.</p>
        <div style={{ height: 260 }}><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={statusData} dataKey="value" nameKey="name" outerRadius={90} label={(e: { name?: string; value?: number }) => `${e.name ?? ""} ${e.value ?? 0}`}>{statusData.map((d, i) => <Cell key={i} fill={d.color} />)}</Pie><Tooltip contentStyle={TOOLTIP_STYLE} itemStyle={TOOLTIP_ITEM} labelStyle={TOOLTIP_LABEL} /></PieChart></ResponsiveContainer></div></div>
      <div className="pl-card"><h3>Daily actual production (m)</h3><p className="pl-sub-t">From the uploaded production rolls matched to this month's POs.</p>
        <div style={{ height: 260 }}>{daily.length === 0 ? <div className="pl-empty">No production confirmations uploaded yet.</div> : <ResponsiveContainer width="100%" height="100%"><LineChart data={daily}><CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} /><XAxis dataKey="date" fontSize={11} stroke={AXIS_STROKE} tick={{ fill: AXIS_STROKE }} /><YAxis fontSize={11} stroke={AXIS_STROKE} tick={{ fill: AXIS_STROKE }} /><Tooltip contentStyle={TOOLTIP_STYLE} itemStyle={TOOLTIP_ITEM} labelStyle={TOOLTIP_LABEL} formatter={(v: unknown) => Number(v).toLocaleString()} /><Line type="monotone" dataKey="produced" stroke="#34D399" strokeWidth={2} dot={false} /></LineChart></ResponsiveContainer>}</div></div>
    </div>
  </>;
}
