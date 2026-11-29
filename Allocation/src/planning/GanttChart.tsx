import { useMemo } from "react";
import type { PlanDoc, GanttData, GanttJob, Computed } from "../lib/planning/plan";
import { addDaysIso, isoToDays, isWorkingDay } from "../lib/planning/dates";
import { dshort } from "./ui";

export type GanttView = "daily" | "weekly" | "monthly";

export interface GanttProps {
  doc: PlanDoc;
  comp: Computed;
  data: GanttData;
  today: string;
  dayWidth: number;
  view: GanttView;
  rowHeight?: number;
  machineNos?: number[]; // filter
  search?: string;
  showCompleted?: boolean;
  selected?: string | null;
  onSelect?: (po: string) => void;
}

export function ganttRange(doc: PlanDoc, data: GanttData): { start: string; end: string; days: number } {
  let start = doc.params.planStart;
  let end = doc.params.planEnd;
  data.jobs.forEach(j => { if (j.start < start) start = j.start; if (j.end > end) end = j.end; });
  doc.downtime.forEach(d => { if (d.end >= doc.params.planStart && d.start <= end) { if (d.start < start) start = d.start; if (d.end > end) end = d.end; } });
  return { start, end, days: isoToDays(end) - isoToDays(start) + 1 };
}

function tooltip(j: GanttJob, machineGauge: string): string {
  return [
    `PO ${j.poNumber}`, j.description, `Machine ${j.machineNo} (${machineGauge})`,
    `${dshort(j.start)} - ${dshort(j.end)}${j.manualSchedule ? " (manual dates)" : ""}`,
    `Order qty ${Math.round(j.qty).toLocaleString()} m, produced ${Math.round(j.confirmed).toLocaleString()} m, remaining ${Math.round(j.remaining).toLocaleString()} m`,
    `Completion ${(j.percent * 100).toFixed(0)}%`, j.hours ? `Run ${j.hours.toFixed(1)} h` : "",
    j.kind === "delayed" ? "DELAYED" : j.kind === "completed" ? "Completed (actual production dates)" : j.kind === "progress" ? "In progress" : "Planned",
    j.conflict ? "CONFLICT: overlaps another job or machine downtime" : "", j.manualMachine ? "Machine set manually" : ""
  ].filter(Boolean).join("\n");
}

const LABEL_W = 132;

export function GanttChart(p: GanttProps) {
  const { doc, comp, data, today, dayWidth, view } = p;
  const rowH = p.rowHeight ?? 34;
  const hol = (doc.params.holidays ?? []).map(h => h.date);
  const range = useMemo(() => ganttRange(doc, data), [doc, data]);
  const term = (p.search ?? "").trim().toLowerCase();

  const rows = useMemo(() => {
    const machines = comp.final.machineLoad.filter(m => !p.machineNos || p.machineNos.indexOf(m.machineNo) >= 0);
    return machines.map(m => {
      let jobs = data.jobs.filter(j => j.machineNo === m.machineNo && (p.showCompleted !== false || j.kind !== "completed"));
      if (term) jobs = jobs.filter(j => j.poNumber.toLowerCase().includes(term) || j.description.toLowerCase().includes(term));
      jobs = jobs.slice().sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.poNumber.localeCompare(b.poNumber)));
      // lanes: overlapping jobs (manual dates, or actual vs planned) are stacked instead of hidden
      const laneEnds: string[] = [];
      const placed = jobs.map(j => {
        let lane = laneEnds.findIndex(e => e < j.start);
        if (lane < 0) { lane = laneEnds.length; laneEnds.push(j.end); } else laneEnds[lane] = j.end;
        return { job: j, lane };
      });
      return { machine: m, placed, lanes: Math.max(1, laneEnds.length) };
    }).filter(r => !term || r.placed.length > 0);
  }, [comp, data.jobs, p.machineNos, p.showCompleted, term]);

  const width = LABEL_W + range.days * dayWidth;
  const dayList: string[] = [];
  for (let i = 0; i < range.days; i++) dayList.push(addDaysIso(range.start, i));
  const idx = (iso: string) => isoToDays(iso) - isoToDays(range.start);
  const showDayLabel = (i: number) => (view === "daily" ? true : view === "weekly" ? i % 7 === 0 : i % 5 === 0);
  const groups: Record<string, boolean> = {};

  return <div className="gt-scroll">
    <div className="gt-inner" style={{ width }}>
      <div className="gt-row gt-head" style={{ height: 40 }}>
        <div className="gt-label" style={{ width: LABEL_W }}><b style={{ color: "#fff" }}>Machine</b></div>
        {dayList.map((d, i) => {
          const off = !isWorkingDay(d, doc.params.weekendCode, hol);
          return <div key={d} className={`gt-day ${off ? "off" : ""} ${d === today ? "today" : ""} ${d > doc.params.planEnd ? "over" : ""}`} style={{ width: dayWidth, height: 40 }} title={d}>
            {showDayLabel(i) ? <>{view === "daily" ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "narrow", timeZone: "UTC" }) : dshort(d).split(" ")[1]}<br /><b>{d.slice(8, 10)}</b></> : ""}
          </div>;
        })}
      </div>
      <div style={{ position: "relative" }}>
        {/* full-height overlays: non-working days, month end, today */}
        <div style={{ position: "absolute", left: LABEL_W, top: 0, bottom: 0, right: 0, pointerEvents: "none", zIndex: 1 }}>
          {dayList.map((d, i) => (!isWorkingDay(d, doc.params.weekendCode, hol) ? <div key={d} className="gt-overlay gt-off" style={{ left: i * dayWidth, width: dayWidth }} /> : null))}
          {doc.params.planEnd >= range.start && doc.params.planEnd <= range.end && <div className="gt-overlay gt-monthend" title={`Month end ${doc.params.planEnd}`} style={{ left: (idx(doc.params.planEnd) + 1) * dayWidth - 1 }} />}
          {today >= range.start && today <= range.end && <div className="gt-overlay gt-todayline" title="Today" style={{ left: idx(today) * dayWidth + dayWidth / 2 - 1 }} />}
        </div>
        {rows.map(r => {
          const showGroup = !groups[r.machine.gauge];
          groups[r.machine.gauge] = true;
          const gaugeCount = comp.final.machineLoad.filter(m => m.gauge === r.machine.gauge).length;
          return <div key={r.machine.machineNo}>
            {showGroup && <div className="gt-group" style={{ width: LABEL_W + 260 }}>{r.machine.gauge} - {gaugeCount} machine{gaugeCount === 1 ? "" : "s"}</div>}
            <div className="gt-row" style={{ height: r.lanes * rowH }}>
              <div className="gt-label" style={{ width: LABEL_W }}>
                <b>{r.machine.machineNo}</b>
                <small>{r.machine.group} - {(r.machine.utilization * 100).toFixed(0)}%{r.machine.flag === "OVERLOAD" ? " OVER" : ""}</small>
              </div>
              <div className="gt-lane" style={{ width: range.days * dayWidth, height: r.lanes * rowH }}>
                {doc.downtime.filter(d => d.machineNo === r.machine.machineNo && d.end >= range.start && d.start <= range.end).map(d => {
                  const s = Math.max(0, idx(d.start));
                  const e = Math.min(range.days - 1, idx(d.end));
                  return <div key={d.id} className="gt-down" title={`Downtime ${d.start} to ${d.end}${d.reason ? ": " + d.reason : ""}`} style={{ left: s * dayWidth, width: (e - s + 1) * dayWidth - 1, top: 3, height: r.lanes * rowH - 6 }} />;
                })}
                {r.placed.map(({ job, lane }) => {
                  const s = idx(job.start);
                  const e = idx(job.end);
                  const w = Math.max(dayWidth - 1, (e - s + 1) * dayWidth - 1);
                  const label = w > 78 ? `${job.poNumber}` : w > 44 ? job.poNumber.slice(-5) : "";
                  return <div key={job.poNumber} className={`gt-bar ${job.kind} ${job.conflict ? "conflict" : ""} ${job.manualMachine || job.manualSchedule ? "manual" : ""} ${p.selected === job.poNumber ? "sel" : ""}`}
                    style={{ left: s * dayWidth, width: w, top: lane * rowH + 5, height: rowH - 10 }} title={tooltip(job, r.machine.gauge)} onClick={() => p.onSelect?.(job.poNumber)}>
                    {job.percent > 0 && job.kind !== "completed" && <div className="gt-fill" style={{ width: `${job.percent * 100}%` }} />}
                    <span>{label}{w > 120 ? ` - ${Math.round(job.percent * 100)}%` : ""}</span>
                  </div>;
                })}
              </div>
            </div>
          </div>;
        })}
        {rows.length === 0 && <div className="pl-empty" style={{ position: "relative", zIndex: 2 }}>No machines or jobs match the filters.</div>}
      </div>
    </div>
  </div>;
}

export function GanttLegend() {
  return <div className="gt-legend">
    <span><i style={{ background: "#0f7770" }} />Planned (not started)</span><span><i style={{ background: "#d97706" }} />In progress (remaining)</span>
    <span><i style={{ background: "#059669" }} />Completed (actual dates)</span><span><i style={{ background: "#dc2626" }} />Delayed / after month end</span>
    <span><i style={{ background: "repeating-linear-gradient(45deg,#fde68a,#fde68a 4px,#fbbf24 4px,#fbbf24 8px)" }} />Machine downtime</span>
    <span><i style={{ background: "#E5E2DA" }} />Non-working day</span><span><i style={{ background: "#ef4444" }} />Today</span><span><i style={{ background: "#fff", border: "2px dashed #7f1d1d" }} />Conflict</span>
  </div>;
}
