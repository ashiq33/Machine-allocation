import { Link } from "react-router-dom";
import { Download } from "lucide-react";
import { usePlan } from "../PlanContext";
import { ChangeBar, GaugePill, Kpi, PlanGate, PlanHeader, Title, n0, n1, pct } from "../ui";
import type { PlanParams } from "../../lib/planning/types";
import { validatePlan } from "../../lib/planning/plan";
import { downloadValidationCsv } from "../../lib/planning/export";
import { networkDaysIntl } from "../../lib/planning/dates";

const WEEKEND: Array<[number, string]> = [[1, "Saturday + Sunday off"], [2, "Sunday + Monday off"], [3, "Monday + Tuesday off"], [4, "Tuesday + Wednesday off"], [5, "Wednesday + Thursday off"], [6, "Thursday + Friday off"], [7, "Friday + Saturday off"],
  [11, "Sunday only off"], [12, "Monday only off"], [13, "Tuesday only off"], [14, "Wednesday only off"], [15, "Thursday only off"], [16, "Friday only off"], [17, "Saturday only off"]];

export default function PlanningPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function Inner({ doc, comp }: { doc: NonNullable<ReturnType<typeof usePlan>["doc"]>; comp: NonNullable<ReturnType<typeof usePlan>["comp"]> }) {
  const { updateDoc, canChangeMachines } = usePlan();
  const P = doc.params;
  const set = <K extends keyof PlanParams>(k: K, v: PlanParams[K]) => updateDoc(d => ({ ...d, params: { ...d.params, [k]: v } }));
  const num = (k: keyof PlanParams, raw: string, min = 0) => { const n = Number(raw); if (raw.trim() !== "" && Number.isFinite(n) && n >= min) set(k, n as never); };
  const issues = validatePlan(doc, comp);
  const days = networkDaysIntl(P.planStart, P.planEnd, P.weekendCode);
  const dis = !canChangeMachines;
  return <>
    <Title title="Production Planning" subtitle="Planning parameters (the workbook's Parameters sheet), demand versus capacity, and data validation. Changing a parameter recalculates the whole allocation."
      action={<><Link className="pl-btn" to="/planning/gantt">Open Gantt chart</Link><Link className="pl-btn" to="/allocation">Allocation results</Link></>} />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Working days in month" value={String(days)} sub={`${P.planStart} to ${P.planEnd}`} tone={days !== P.defaultDays ? "warn" : undefined} />
      <Kpi label="Capacity per machine" value={`${n0(P.defaultDays * P.hoursPerDay * P.defaultEfficiency)} h`} sub={`${P.defaultDays} days x ${P.hoursPerDay} h`} />
      <Kpi label="Total load" value={`${n0(comp.final.totals.totalLoadHours)} h`} sub={`of ${n0(comp.final.totals.totalCapacityHours)} h`} />
      <Kpi label="Changeovers" value={n0(comp.final.totals.changeovers)} />
    </div>
    <ChangeBar />
    <div className="pl-grid pl-g2">
      <div className="pl-card">
        <h3>Planning parameters</h3><p className="pl-sub-t">Same inputs as the Excel workbook. Dates are ISO (yyyy-mm-dd).</p>
        <div className="pl-grid pl-g2" style={{ gap: 12 }}>
          <div><label className="pl-label-f">Hours per production day</label><input className="pl-input" disabled={dis} type="number" value={P.hoursPerDay} onChange={e => num("hoursPerDay", e.target.value, 1)} /></div>
          <div><label className="pl-label-f">Available production days / machine</label><input className="pl-input" disabled={dis} type="number" value={P.defaultDays} onChange={e => num("defaultDays", e.target.value)} /></div>
          <div><label className="pl-label-f">Efficiency / availability (%)</label><input className="pl-input" disabled={dis} type="number" value={Math.round(P.defaultEfficiency * 1000) / 10} onChange={e => num("defaultEfficiency", String(Number(e.target.value) / 100))} /></div>
          <div><label className="pl-label-f">Weekly day(s) off (WORKDAY.INTL code)</label><select className="pl-select" disabled={dis} value={P.weekendCode} onChange={e => set("weekendCode", Number(e.target.value))}>{WEEKEND.map(w => <option key={w[0]} value={w[0]}>{w[0]} - {w[1]}</option>)}</select></div>
          <div><label className="pl-label-f">Plan month start</label><input className="pl-input" disabled={dis} type="date" value={P.planStart} onChange={e => e.target.value && set("planStart", e.target.value)} /></div>
          <div><label className="pl-label-f">Plan month end (all orders must finish by)</label><input className="pl-input" disabled={dis} type="date" value={P.planEnd} onChange={e => e.target.value && set("planEnd", e.target.value)} /></div>
          <div><label className="pl-label-f">Machine match level</label><select className="pl-select" disabled={dis} value={P.matchLevel} onChange={e => set("matchLevel", e.target.value as PlanParams["matchLevel"])}><option value="GAUGE">GAUGE - any bar (confirmed)</option><option value="BAR+GAUGE">BAR+GAUGE - same bar count too</option></select></div>
          <div><label className="pl-label-f">Same-material stickiness (hours)</label><input className="pl-input" disabled={dis} type="number" value={P.stickinessHours} onChange={e => num("stickinessHours", e.target.value)} /></div>
          <div><label className="pl-label-f">Overload threshold (%)</label><input className="pl-input" disabled={dis} type="number" value={Math.round(P.overloadThreshold * 100)} onChange={e => num("overloadThreshold", String(Number(e.target.value) / 100))} /></div>
          <div><label className="pl-label-f">Near-limit warning (%)</label><input className="pl-input" disabled={dis} type="number" value={Math.round(P.warnThreshold * 100)} onChange={e => num("warnThreshold", String(Number(e.target.value) / 100))} /></div>
          <div><label className="pl-label-f">Order counts as Completed when remaining is at most (m)</label><input className="pl-input" disabled={dis} type="number" value={P.completedToleranceM} onChange={e => num("completedToleranceM", e.target.value)} /></div>
        </div>
        <label style={{ display: "block", fontSize: 13, marginTop: 12 }}><input type="checkbox" disabled={dis} checked={doc.settings.lockProducedToActualMachine} onChange={e => updateDoc(d => ({ ...d, settings: { ...d.settings, lockProducedToActualMachine: e.target.checked } }))} /> Lock orders that already have production to the machine that produced them <small style={{ color: "#78857f" }}>(what the workbook does by typing the machine in column U)</small></label>
      </div>
      <div className="pl-card">
        <h3>Demand vs capacity by gauge</h3><p className="pl-sub-t">Workbook "Demand vs capacity by gauge" table.</p>
        <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>Gauge</th><th className="num">Orders</th><th className="num">Demand h</th><th className="num">Machines</th><th className="num">Capacity h</th><th className="num">Required %</th><th className="num">Allocated h</th><th className="num">Allocated %</th><th className="num">Spread</th></tr></thead>
          <tbody>{comp.final.gaugeSummary.map(g => <tr key={g.gauge}><td><GaugePill gauge={g.gauge} /></td><td className="num">{g.orders}</td><td className="num">{n1(g.demandHours)}</td><td className="num">{g.machines}</td><td className="num">{n1(g.capacityHours)}</td><td className="num">{pct(g.requiredUtil)}</td><td className="num">{n1(g.allocatedHours)}</td><td className="num">{pct(g.allocatedUtil)}</td><td className="num">{pct(g.spread)}</td></tr>)}</tbody></table></div>
        <h3 style={{ marginTop: 18 }}>Machine configuration check</h3>
        <table className="pl-table"><tbody>
          <tr><td>Total machines</td><td className="num">{doc.machines.filter(m => m.active).length} / {P.expectedMachines}</td></tr>
          <tr><td>28G machines</td><td className="num">{doc.machines.filter(m => m.active && m.gauge === "28G").length} / {P.expected28}</td></tr>
          <tr><td>32G machines</td><td className="num">{doc.machines.filter(m => m.active && m.gauge === "32G").length} / {P.expected32}</td></tr>
          <tr><td>22G machines</td><td className="num">{doc.machines.filter(m => m.active && m.gauge === "22G").length} / {P.expected22}</td></tr>
        </tbody></table>
      </div>
    </div>
    <div className="pl-card" style={{ marginTop: 16 }}>
      <div className="pl-toolbar" style={{ marginBottom: 6 }}><h3 style={{ margin: 0 }}>Data validation ({issues.length})</h3><span className="grow" /><button className="pl-btn small" onClick={() => downloadValidationCsv(issues, `validation_${doc.planMonth.slice(0, 7)}.csv`)} disabled={issues.length === 0}><Download size={14} />Download report</button></div>
      {issues.length === 0 && <div className="pl-notice success">All validation checks passed.</div>}
      <div style={{ maxHeight: 320, overflow: "auto" }}>{issues.map((i, k) => <div key={k} className="pl-issue"><span className={`pl-pill ${i.severity === "error" ? "red" : i.severity === "warning" ? "amber" : "blue"}`}>{i.severity}</span><span><b>{i.sheet}</b> - {i.message}</span></div>)}</div>
    </div>
  </>;
}
