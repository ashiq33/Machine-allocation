import { memo, useCallback, useEffect, useMemo, useRef } from "react";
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
  collapsed?: string[]; // machine numbers whose rows are folded
  onToggleMachine?: (machineNo: number) => void;
  onSelect?: (po: string) => void;
  compact?: boolean; // dashboard: no description column
}

export function ganttRange(doc: PlanDoc, data: GanttData): { start: string; end: string; days: number } {
  let start = doc.params.planStart;
  let end = doc.params.planEnd;
  data.jobs.forEach(j => {
    const s = j.actualStart && j.actualStart < j.start ? j.actualStart : j.start;
    if (s < start) start = s;
    if (j.end > end) end = j.end;
  });
  doc.downtime.forEach(d => { if (d.end >= doc.params.planStart && d.start <= end) { if (d.start < start) start = d.start; if (d.end > end) end = d.end; } });
  return { start, end, days: isoToDays(end) - isoToDays(start) + 1 };
}

const KIND_LABEL: Record<GanttJob["kind"], string> = { planned: "Not started", progress: "In progress", completed: "Completed", delayed: "Delayed" };

export function jobTooltip(j: GanttJob, gauge: string): string {
  return [
    `PO ${j.poNumber}${j.ko ? "  (KO " + j.ko + ")" : ""}`, j.description, `Machine ${j.machineNo} (${gauge})`,
    `Planned: ${dshort(j.start)} - ${dshort(j.end)}${j.manualSchedule ? " (manual dates)" : ""}`,
    j.actualStart ? `Production: ${dshort(j.actualStart)} - ${dshort(j.actualEnd)}` : "",
    `Planned qty ${Math.round(j.qty).toLocaleString()} m`, `Completed ${Math.round(j.confirmed).toLocaleString()} m`, `Remaining ${Math.round(j.remaining).toLocaleString()} m`,
    `Progress ${(j.percent * 100).toFixed(0)}%`, `Status: ${KIND_LABEL[j.kind]}`,
    j.overrunsMonth ? "Finishes after the month end" : "", j.conflict ? "CONFLICT with another job or downtime" : "", j.manualMachine ? "Machine set manually" : ""
  ].filter(Boolean).join("\n");
}

export const COL_MACHINE = 74;
export const COL_PO = 112;
export const COL_DESC = 210;

interface RowProps {
  job: GanttJob;
  gauge: string;
  start: number; // day index of bar start (incl. real production before the plan)
  end: number;
  dayWidth: number;
  rowH: number;
  days: number;
  selected: boolean;
  compact: boolean;
  onSelect?: (po: string) => void;
}

// One row per order. Memoised so scrolling, hovering or selecting another order never re-renders all rows (no flicker).
const OrderRow = memo(function OrderRow(p: RowProps) {
  const { job, dayWidth, rowH } = p;
  const w = Math.max(dayWidth - 1, (p.end - p.start + 1) * dayWidth - 1);
  const pctText = `${Math.round(job.percent * 100)}%`;
  const showText = w > 62;
  return <div className={`gt-orow ${p.selected ? "sel" : ""}`} style={{ height: rowH }}>
    <div className="gt-cell" style={{ width: COL_MACHINE, left: 0, color: "#78857f" }}>{job.machineNo}</div>
    <div className="gt-cell gt-c-po" style={{ width: COL_PO, left: COL_MACHINE }} onClick={() => p.onSelect?.(job.poNumber)}><div style={{ lineHeight: 1.15 }}><b>{job.poNumber}</b>{job.ko !== "" && <small style={{ display: "block", color: "#78857f", fontSize: 10.5 }}>KO {job.ko}</small>}</div></div>
    {!p.compact && <div className="gt-cell gt-c-desc" style={{ width: COL_DESC, left: COL_MACHINE + COL_PO }} title={job.description} onClick={() => p.onSelect?.(job.poNumber)}>{job.description}</div>}
    <div className="gt-track" style={{ width: p.days * dayWidth, height: rowH }}>
      <div className={`gt-bar2 ${job.kind} ${job.conflict ? "conflict" : ""} ${p.selected ? "sel" : ""}`} title={jobTooltip(job, p.gauge)} onClick={() => p.onSelect?.(job.poNumber)}
        style={{ left: p.start * dayWidth, width: w, top: 6, height: rowH - 12 }}>
        <div className="gt-prog" style={{ width: `${job.percent * 100}%` }} />
        {job.manualMachine || job.manualSchedule ? <i className="gt-m">M</i> : null}
        <span>{showText ? `${pctText}${w > 120 ? ` - ${Math.round(job.confirmed).toLocaleString()} / ${Math.round(job.qty).toLocaleString()} m` : ""}` : ""}</span>
      </div>
    </div>
  </div>;
});

export function GanttChart(p: GanttProps) {
  const { doc, comp, data, today, dayWidth, view } = p;
  const rowH = p.rowHeight ?? 34;
  const compact = Boolean(p.compact);
  const range = useMemo(() => ganttRange(doc, data), [doc, data]);
  const hol = useMemo(() => (doc.params.holidays ?? []).map(h => h.date), [doc.params.holidays]);
  const term = (p.search ?? "").trim().toLowerCase();
  const collapsed = p.collapsed ?? [];
  const scroller = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number } | null>(null);
  const leftW = COL_MACHINE + COL_PO + (compact ? 0 : COL_DESC);

  const groups = useMemo(() => {
    const machines = comp.final.machineLoad.filter(m => !p.machineNos || p.machineNos.indexOf(m.machineNo) >= 0);
    return machines.map(m => {
      let jobs = data.jobs.filter(j => j.machineNo === m.machineNo && (p.showCompleted !== false || j.kind !== "completed"));
      if (term) jobs = jobs.filter(j => j.poNumber.toLowerCase().includes(term) || j.ko.toLowerCase().includes(term) || j.description.toLowerCase().includes(term));
      jobs = jobs.slice().sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.poNumber.localeCompare(b.poNumber)));
      return { machine: m, jobs };
    }).filter(g => !term || g.jobs.length > 0);
  }, [comp.final.machineLoad, data.jobs, p.machineNos, p.showCompleted, term]);

  const dayList = useMemo(() => { const l: string[] = []; for (let i = 0; i < range.days; i++) l.push(addDaysIso(range.start, i)); return l; }, [range]);
  const idx = useCallback((iso: string) => isoToDays(iso) - isoToDays(range.start), [range.start]);
  const showDayLabel = (i: number) => (view === "daily" ? true : view === "weekly" ? i % 7 === 0 : i % 5 === 0);
  const trackW = range.days * dayWidth;
  const monthSpans = useMemo(() => {
    const out: Array<{ label: string; from: number; len: number }> = [];
    dayList.forEach((d, i) => {
      const label = new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
      const last = out[out.length - 1];
      if (last && last.label === label) last.len += 1; else out.push({ label, from: i, len: 1 });
    });
    return out;
  }, [dayList]);

  // scroll to "today" when the chart opens, keep the position otherwise
  const scrolled = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el || scrolled.current) return;
    scrolled.current = true;
    if (today >= range.start && today <= range.end) el.scrollLeft = Math.max(0, idx(today) * dayWidth - 160);
  }, [today, range, idx, dayWidth]);

  // drag the chart with the mouse to scroll sideways
  const onDown = (e: { clientX: number; target: unknown; button?: number }) => {
    const t = e.target as { closest?: (s: string) => unknown } | null;
    if (!scroller.current || (t && t.closest && t.closest(".gt-bar2"))) return;
    drag.current = { x: e.clientX, left: scroller.current.scrollLeft };
    scroller.current.classList.add("dragging");
  };
  const onMove = (e: { clientX: number }) => { if (drag.current && scroller.current) scroller.current.scrollLeft = drag.current.left - (e.clientX - drag.current.x); };
  const onUp = () => { drag.current = null; scroller.current?.classList.remove("dragging"); };

  const dayHeaderH = 40;
  const monthHeaderH = 22;
  return <div className="gt-scroll2" ref={scroller} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp}>
    <div style={{ width: leftW + trackW, position: "relative" }}>
      {/* header: month row + day row; the left columns stay fixed while the dates scroll */}
      <div className="gt-hd" style={{ height: monthHeaderH + dayHeaderH }}>
        <div className="gt-hl" style={{ width: leftW, height: monthHeaderH + dayHeaderH }}>
          <div className="gt-hc" style={{ width: COL_MACHINE, left: 0 }}>Machine</div>
          <div className="gt-hc" style={{ width: COL_PO, left: COL_MACHINE }}>PO / KO</div>
          {!compact && <div className="gt-hc" style={{ width: COL_DESC, left: COL_MACHINE + COL_PO }}>Description</div>}
        </div>
        <div style={{ position: "relative", width: trackW, height: monthHeaderH + dayHeaderH }}>
          {monthSpans.map(m => <div key={m.label + m.from} className="gt-month" style={{ left: m.from * dayWidth, width: m.len * dayWidth, height: monthHeaderH }}>{m.len * dayWidth > 70 ? m.label : ""}</div>)}
          {dayList.map((d, i) => {
            const off = !isWorkingDay(d, doc.params.weekendCode, hol);
            const isHol = hol.indexOf(d) >= 0;
            return <div key={d} className={`gt-day2 ${off ? "off" : ""} ${isHol ? "hol" : ""} ${d === today ? "today" : ""} ${d > doc.params.planEnd ? "over" : ""}`}
              style={{ left: i * dayWidth, width: dayWidth, top: monthHeaderH, height: dayHeaderH }} title={`${d}${isHol ? " (holiday)" : off ? " (day off)" : ""}`}>
              {showDayLabel(i) ? <>{view === "daily" ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "narrow", timeZone: "UTC" }) : ""}<br /><b>{d.slice(8, 10)}</b></> : ""}
            </div>;
          })}
        </div>
      </div>

      <div style={{ position: "relative" }}>
        {/* overlays on the date area only: non-working days, holidays, month end, today */}
        <div style={{ position: "absolute", left: leftW, top: 0, bottom: 0, width: trackW, pointerEvents: "none", zIndex: 1 }}>
          {dayList.map((d, i) => (!isWorkingDay(d, doc.params.weekendCode, hol) ? <div key={d} className="gt-ov gt-off2" style={{ left: i * dayWidth, width: dayWidth }} /> : null))}
          {doc.params.planEnd >= range.start && doc.params.planEnd <= range.end && <div className="gt-ov gt-monthend2" style={{ left: (idx(doc.params.planEnd) + 1) * dayWidth - 1 }} />}
          {today >= range.start && today <= range.end && <div className="gt-ov gt-today2" style={{ left: idx(today) * dayWidth + dayWidth / 2 - 1 }} />}
        </div>

        {groups.map(g => {
          const isCollapsed = collapsed.indexOf(String(g.machine.machineNo)) >= 0;
          const downs = doc.downtime.filter(d => d.machineNo === g.machine.machineNo && d.end >= range.start && d.start <= range.end);
          return <div key={g.machine.machineNo} className="gt-grp">
            <div className="gt-ghead" style={{ height: 28 }}>
              <div className="gt-gleft" style={{ width: leftW }} onClick={() => p.onToggleMachine?.(g.machine.machineNo)}>
                <span className="gt-caret">{isCollapsed ? "+" : "-"}</span><b>{g.machine.machineNo}</b><span className="pl-pill grey" style={{ marginLeft: 6 }}>{g.machine.gauge}</span><span className={`pl-pill ${g.machine.workingHours === 24 ? "violet" : "grey"}`} style={{ marginLeft: 4 }}>{g.machine.workingHours}h</span>
                <small>{g.jobs.length} order{g.jobs.length === 1 ? "" : "s"} - {(g.machine.utilization * 100).toFixed(0)}%{g.machine.flag === "OVERLOAD" ? " OVERLOAD" : ""}</small>
              </div>
              <div className="gt-gtrack" style={{ width: trackW, height: 28 }}>
                <div className={`gt-load ${g.machine.flag === "OVERLOAD" ? "bad" : g.machine.flag === "NEAR LIMIT" ? "warn" : ""}`} style={{ width: `${Math.min(100, g.machine.utilization * 100)}%` }} />
                {downs.map(d => { const s = Math.max(0, idx(d.start)); const e = Math.min(range.days - 1, idx(d.end)); return <div key={d.id} className="gt-down2" title={`Downtime ${d.start} to ${d.end}${d.reason ? ": " + d.reason : ""}`} style={{ left: s * dayWidth, width: (e - s + 1) * dayWidth - 1 }} />; })}
              </div>
            </div>
            {!isCollapsed && g.jobs.map(j => {
              const s = idx(j.actualStart && j.actualStart < j.start ? j.actualStart : j.start);
              return <OrderRow key={j.poNumber} job={j} gauge={g.machine.gauge} start={s} end={idx(j.end)} dayWidth={dayWidth} rowH={rowH} days={range.days}
                selected={p.selected === j.poNumber} compact={compact} onSelect={p.onSelect} />;
            })}
            {!isCollapsed && g.jobs.length === 0 && <div className="gt-orow" style={{ height: 26 }}><div className="gt-cell" style={{ width: leftW - COL_MACHINE, left: COL_MACHINE, color: "#98a39e" }}>idle - no orders</div></div>}
          </div>;
        })}
        {groups.length === 0 && <div className="pl-empty" style={{ position: "relative", zIndex: 2 }}>No machines or orders match the filters.</div>}
      </div>
    </div>
  </div>;
}

export function GanttLegend() {
  return <div className="gt-legend">
    <span><i style={{ background: "#7DA8A4" }} />Not started (0%)</span><span><i style={{ background: "#F59E0B" }} />In progress (1-99%)</span>
    <span><i style={{ background: "#10B981" }} />Completed (100%)</span><span><i style={{ background: "#DC2626" }} />Delayed (past planned end, quantity remaining)</span>
    <span><i style={{ background: "rgba(255,255,255,.9)", border: "1px solid #aaa" }} />lighter part = completed share</span>
    <span><i style={{ background: "repeating-linear-gradient(45deg,#fde68a,#fde68a 4px,#fbbf24 4px,#fbbf24 8px)" }} />Machine downtime</span>
    <span><i style={{ background: "#E5E2DA" }} />Day off / holiday</span><span><i style={{ background: "#ef4444" }} />Today</span><span><i style={{ background: "#fff", border: "2px dashed #7f1d1d" }} />Conflict</span>
  </div>;
}
