import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { usePlan } from "../PlanContext";
import { GaugePill, Kpi, Meter, PlanGate, PlanHeader, StatusPill, Title, n0, n1, pct } from "../ui";
import { downloadText, downloadValidationCsv, exportPlanWorkbook } from "../../lib/planning/export";
import { validatePlan } from "../../lib/planning/plan";

type Tab = "machine" | "orders" | "gauge" | "validation";

export default function ReportsPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function csv(rows: Array<Array<string | number>>): string {
  return rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
}

function Inner({ doc, comp }: { doc: NonNullable<ReturnType<typeof usePlan>["doc"]>; comp: NonNullable<ReturnType<typeof usePlan>["comp"]> }) {
  const { setNotice } = usePlan();
  const [tab, setTab] = useState<Tab>("machine");
  const [busy, setBusy] = useState(false);
  const t = comp.final.totals;
  const issues = useMemo(() => validatePlan(doc, comp), [doc, comp]);

  const producedBy = useMemo(() => { const m = new Map<number, number>(); comp.rolls.forEach(r => { if (r.poNumber !== "" && r.machineNo !== null) m.set(r.machineNo, (m.get(r.machineNo) ?? 0) + r.mtrs); }); return m; }, [comp.rolls]);
  const machineRows = comp.final.machineLoad.map(m => {
    const assigned = comp.final.orders.filter(r => r.state === "ALLOCATED" && r.machineNo === m.machineNo);
    const orderQty = assigned.reduce((s, r) => s + (r.qty ?? 0), 0);
    const produced = producedBy.get(m.machineNo) ?? 0;
    return { m, orderQty, produced, remaining: m.allocatedQty, progress: orderQty + produced > 0 ? produced / (produced + m.allocatedQty || 1) : 0 };
  });

  const doExport = async () => { setBusy(true); try { await exportPlanWorkbook(doc, comp); } catch (e) { setNotice({ kind: "error", text: `Export failed: ${e instanceof Error ? e.message : String(e)}` }); } finally { setBusy(false); } };
  const exportCurrent = () => {
    const name = `${tab}_report_${doc.planMonth.slice(0, 7)}.csv`;
    if (tab === "machine") downloadText(csv([["Machine", "Gauge", "Orders", "Allocated remaining (m)", "Produced (m)", "Load h", "Capacity h", "Utilization"], ...machineRows.map(r => [r.m.machineNo, r.m.gauge, r.m.orders, Math.round(r.remaining), Math.round(r.produced), r.m.loadHours.toFixed(1), r.m.capacityHours.toFixed(1), (r.m.utilization * 100).toFixed(1) + "%"])]), name);
    else if (tab === "orders") downloadText(csv([["PO", "KO", "Description", "Gauge", "Order qty", "Produced", "Remaining", "% complete", "Status", "Machine"], ...comp.final.orders.map(r => [r.poNumber, r.ko, r.description, r.gauge, r.qty ?? 0, Math.round(r.confirmedQty), Math.round(r.remainingQty ?? 0), r.qty ? ((r.confirmedQty / r.qty) * 100).toFixed(0) + "%" : "", r.status, r.machineNo ?? r.state])]), name);
    else if (tab === "gauge") downloadText(csv([["Gauge", "Orders", "Demand h", "Machines", "Capacity h", "Required %", "Allocated h", "Allocated %"], ...comp.final.gaugeSummary.map(g => [g.gauge, g.orders, g.demandHours.toFixed(1), g.machines, g.capacityHours.toFixed(1), (g.requiredUtil * 100).toFixed(1), g.allocatedHours.toFixed(1), (g.allocatedUtil * 100).toFixed(1)])]), name);
    else downloadValidationCsv(issues, name);
  };

  return <>
    <Title title="Reports" subtitle="Planned versus actual production by machine, order completion, gauge summary and the validation report. Export any report to CSV, or the whole plan to a formatted Excel workbook."
      action={<><button className="pl-btn" onClick={exportCurrent}><Download size={15} />Export this report (CSV)</button><button className="pl-btn primary" disabled={busy} onClick={() => void doExport()}><Download size={15} />{busy ? "Preparing..." : "Export full Excel workbook"}</button></>} />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Ordered (m)" value={n0(t.totalOrderQty)} /><Kpi label="Produced (m)" value={n0(t.totalConfirmedQty)} tone="good" />
      <Kpi label="Remaining (m)" value={n0(t.totalRemainingQty)} /><Kpi label="Completion" value={pct(t.totalOrderQty ? t.totalConfirmedQty / t.totalOrderQty : 0)} />
    </div>
    <div className="pl-tabs">{([["machine", "Plan vs actual by machine"], ["orders", "Order completion"], ["gauge", "Gauge summary"], ["validation", "Validation"]] as Array<[Tab, string]>).map(([k, l]) => <button key={k} className={`pl-tab ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>{l}</button>)}</div>

    {tab === "machine" && <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>Machine</th><th>Gauge</th><th className="num">Hours / day</th><th className="num">Orders</th><th className="num">Produced (m)</th><th className="num">Remaining allocated (m)</th><th>Production progress</th><th className="num">Load (h)</th><th className="num">Capacity (h)</th><th className="num">Utilization</th></tr></thead>
      <tbody>{machineRows.map(r => <tr key={r.m.machineNo}><td><b>{r.m.machineNo}</b></td><td><GaugePill gauge={r.m.gauge} /></td><td className="num">{r.m.workingHours}</td><td className="num">{r.m.orders}</td><td className="num">{n0(r.produced)}</td><td className="num">{n0(r.remaining)}</td>
        <td style={{ minWidth: 140 }}><div style={{ display: "flex", gap: 6, alignItems: "center" }}><div style={{ flex: 1 }}><Meter value={r.progress} /></div>{pct(r.progress, 0)}</div></td><td className="num">{n1(r.m.loadHours)}</td><td className="num">{n1(r.m.capacityHours)}</td><td className="num">{pct(r.m.utilization)}</td></tr>)}</tbody></table></div>}

    {tab === "orders" && <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>PO</th><th>KO (Legacy)</th><th>Description</th><th className="num">Order qty</th><th className="num">Produced</th><th className="num">Remaining</th><th>Completion</th><th>Status</th><th>Machine</th></tr></thead>
      <tbody>{comp.final.orders.map(r => { const p = r.qty ? Math.min(1, r.confirmedQty / r.qty) : 0; return <tr key={r.poNumber}><td><b>{r.poNumber}</b></td><td>{r.ko || "-"}</td><td style={{ maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.description}>{r.description}</td><td className="num">{n0(r.qty)}</td><td className="num">{n0(r.confirmedQty)}</td><td className="num">{n0(r.remainingQty)}</td>
        <td style={{ minWidth: 130 }}><div style={{ display: "flex", gap: 6, alignItems: "center" }}><div style={{ flex: 1 }}><Meter value={p} /></div>{pct(p, 0)}</div></td><td><StatusPill status={r.status} /></td><td>{r.machineNo ?? r.state}</td></tr>; })}</tbody></table></div>}

    {tab === "gauge" && <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>Gauge</th><th className="num">Orders</th><th className="num">Demand (h)</th><th className="num">Machines</th><th className="num">Capacity (h)</th><th className="num">Required %</th><th className="num">Allocated (h)</th><th className="num">Allocated %</th><th className="num">Idle (h)</th></tr></thead>
      <tbody>{comp.final.gaugeSummary.map(g => <tr key={g.gauge}><td><GaugePill gauge={g.gauge} /></td><td className="num">{g.orders}</td><td className="num">{n1(g.demandHours)}</td><td className="num">{g.machines}</td><td className="num">{n1(g.capacityHours)}</td><td className="num">{pct(g.requiredUtil)}</td><td className="num">{n1(g.allocatedHours)}</td><td className="num">{pct(g.allocatedUtil)}</td><td className="num">{n1(g.idleHours)}</td></tr>)}</tbody></table></div>}

    {tab === "validation" && <div className="pl-card">{issues.length === 0 ? <div className="pl-notice success">All validation checks passed.</div> : issues.map((i, k) => <div key={k} className="pl-issue"><span className={`pl-pill ${i.severity === "error" ? "red" : i.severity === "warning" ? "amber" : "blue"}`}>{i.severity}</span><span><b>{i.sheet}</b> - {i.message}</span></div>)}</div>}
  </>;
}
