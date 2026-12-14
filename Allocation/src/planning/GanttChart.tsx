import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { PlanDoc, GanttData, GanttJob, Computed } from "../lib/planning/plan";
import { addDaysIso, isoToDays, isWorkingDay } from "../lib/planning/dates";
import { dshort } from "./ui";
import "./telemetry-gantt.css";

export type GanttView = "daily" | "weekly" | "monthly";
type TelemetryMode = "detailed" | "swimlane";

export interface GanttProps {
  doc: PlanDoc;
  comp: Computed;
  data: GanttData;
  today: string;
  dayWidth: number;
  view: GanttView;
  rowHeight?: number;
  machineNos?: number[];
  search?: string;
  showCompleted?: boolean;
  selected?: string | null;
  collapsed?: string[];
  onToggleMachine?: (machineNo: number) => void;
  onSelect?: (po: string) => void;
  compact?: boolean;
  onReschedule?: (poNumber: string, startIso: string, endIso: string, machineNo?: number) => void;
}

const KIND_LABEL: Record<GanttJob["kind"], string> = {
  completed: "Done",
  progress: "In progress",
  planned: "Scheduled",
  delayed: "Delayed",
};

function calcSimPct(job: GanttJob, s: number, e: number, simOffsetDays: number): number {
  const basePct = Math.max(0, Math.min(100, Math.round((job.percent ?? 0) * 100)));
  if (simOffsetDays > 0 && job.kind !== "completed") {
    return Math.min(100, Math.max(basePct, Math.round(((simOffsetDays - s) / Math.max(1, e - s + 1)) * 100)));
  }
  return basePct;
}

interface RowProps {
  job: GanttJob;
  gauge: string;
  start: number;
  end: number;
  dayWidth: number;
  rowH: number;
  days: number;
  selected: boolean;
  compact: boolean;
  sidebarW: number;
  simOffsetDays: number;
  onSelect?: (po: string) => void;
  onDragStart?: (e: ReactPointerEvent<HTMLDivElement>, job: GanttJob, mode: "move" | "left" | "right") => void;
}

const OrderRow = memo(function OrderRow({
  job,
  gauge,
  start,
  end,
  dayWidth,
  rowH,
  days,
  selected,
  compact,
  sidebarW,
  simOffsetDays,
  onSelect,
  onDragStart,
}: RowProps) {
  const s = Math.max(0, start);
  const e = Math.min(days - 1, Math.max(s, end));
  const left = s * dayWidth + 2;
  const width = Math.max(dayWidth - 4, (e - s + 1) * dayWidth - 4);
  const simPct = calcSimPct(job, s, e, simOffsetDays);

  const isUrgent = job.kind === "delayed" || job.overrunsMonth || job.conflict;
  const isDone = job.kind === "completed" || simPct >= 100;
  const barCls = [
    "ptcc-bar",
    isUrgent ? "urgent" : "",
    isDone ? "done" : "",
    job.conflict ? "conflict" : "",
    selected ? "sel" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const fillBg = isUrgent
    ? "linear-gradient(90deg, rgba(244,63,94,0.25), rgba(244,63,94,0.52))"
    : isDone
      ? "linear-gradient(90deg, rgba(16,185,129,0.25), rgba(16,185,129,0.52))"
      : "linear-gradient(90deg, rgba(6,182,212,0.22), rgba(6,182,212,0.48))";
  const waveColor = isUrgent ? "#F43F5E" : isDone ? "#10B981" : "#06B6D4";
  const modeTag = job.manualMachine || job.manualSchedule ? "M" : "A";
  const producedEst = Math.round((job.qty * simPct) / 100);

  return (
    <div className="ptcc-row" style={{ height: rowH }}>
      <div className="ptcc-rleft" style={{ width: sidebarW, minWidth: sidebarW }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <span className="ptcc-mono" style={{ fontSize: 12, fontWeight: 700, color: isUrgent ? "#FDA4AF" : "#F8FAFC" }}>
            {job.poNumber}
          </span>
          <span className="ptcc-mono" style={{ fontSize: 10, color: "#64748B" }}>
            {job.ko || gauge}
          </span>
        </div>
        {!compact && (
          <div
            style={{
              fontSize: 11,
              color: "#94A3B8",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
            title={job.description}
          >
            {job.description || KIND_LABEL[job.kind]}
          </div>
        )}
      </div>

      <div
        className="ptcc-track"
        style={{
          backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent ${dayWidth - 1}px, rgba(148,163,184,0.06) ${dayWidth - 1}px, rgba(148,163,184,0.06) ${dayWidth}px)`,
        }}
      >
        <div
          className={barCls}
          data-po={job.poNumber}
          style={{ left, width, height: Math.max(28, rowH - 14) }}
          onClick={() => onSelect?.(job.poNumber)}
          onPointerDown={(ev) => onDragStart?.(ev, job, "move")}
          title={`PO ${job.poNumber}${job.ko ? ` (${job.ko})` : ""} · ${producedEst.toLocaleString()} / ${job.qty.toLocaleString()} m (${simPct}%)`}
        >
          <div className="ptcc-fill" style={{ width: `${simPct}%` }}>
            <div style={{ position: "absolute", inset: 0, background: fillBg }} />
            <svg className="ptcc-wave" viewBox="0 0 20 40" preserveAspectRatio="none">
              <path d="M10,0 Q18,10 10,20 T10,40 L0,40 L0,0 Z" fill={waveColor} fillOpacity="0.48" />
            </svg>
          </div>
          <div
            style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 7, cursor: "ew-resize", zIndex: 4 }}
            onPointerDown={(ev) => {
              ev.stopPropagation();
              onDragStart?.(ev, job, "left");
            }}
          />
          <div className="ptcc-bar-content">
            <span
              className="ptcc-mono"
              style={{
                fontSize: 9,
                fontWeight: 700,
                padding: "1px 4px",
                borderRadius: 4,
                background: modeTag === "M" ? "rgba(245,158,11,0.22)" : "rgba(6,182,212,0.22)",
                color: modeTag === "M" ? "#FCD34D" : "#67E8F9",
                border: `1px solid ${modeTag === "M" ? "rgba(245,158,11,0.45)" : "rgba(6,182,212,0.4)"}`,
              }}
            >
              {modeTag}
            </span>
            <span className="ptcc-mono" style={{ fontSize: 11, fontWeight: 700, color: "#F8FAFC", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {job.poNumber}
            </span>
            <span className="ptcc-mono" style={{ fontSize: 10, color: "#CBD5E1", flexShrink: 0 }}>
              {simPct}%
            </span>
          </div>
          <div
            style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: 7, cursor: "ew-resize", zIndex: 4 }}
            onPointerDown={(ev) => {
              ev.stopPropagation();
              onDragStart?.(ev, job, "right");
            }}
          />
        </div>
      </div>
    </div>
  );
});

export function GanttChart(p: GanttProps) {
  const compact = Boolean(p.compact);
  const rowH = p.rowHeight ?? (compact ? 42 : 54);
  const sidebarW = compact ? 200 : 270;
  const dw = p.dayWidth;

  const [telemetryMode, setTelemetryMode] = useState<TelemetryMode>("detailed");
  const [holo, setHolo] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 5 | 15>(1);
  const [simOffset, setSimOffset] = useState(0);
  const [localOverrides, setLocalOverrides] = useState<Record<string, { start: string; end: string; machineNo: number }>>({});
  const [undoStack, setUndoStack] = useState<Array<Record<string, { start: string; end: string; machineNo: number }>>>([]);
  const [toast, setToast] = useState<string>("");

  const scrollRef = useRef<HTMLDivElement>(null);

  const range = useMemo(() => {
    let start = p.doc.params.planStart || p.today;
    let end = p.doc.params.planEnd || addDaysIso(start, 30);
    for (const j of p.data.jobs) {
      const s = j.actualStart || j.start;
      const e = j.actualEnd || j.end;
      if (s && s < start) start = s;
      if (e && e > end) end = e;
    }
    const days = Math.max(1, isoToDays(end) - isoToDays(start) + 1);
    return { start, end, days };
  }, [p.doc.params.planStart, p.doc.params.planEnd, p.today, p.data.jobs]);

  const idx = useCallback((iso: string) => isoToDays(iso) - isoToDays(range.start), [range.start]);
  const todayIdx = useMemo(() => Math.max(0, Math.min(range.days - 1, idx(p.today) + simOffset)), [idx, p.today, range.days, simOffset]);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setSimOffset((prev) => {
        const next = prev + 0.1 * speed;
        return idx(p.today) + next >= range.days ? 0 : next;
      });
    }, 180);
    return () => window.clearInterval(id);
  }, [playing, speed, idx, p.today, range.days]);

  const handleUndo = useCallback(() => {
    setUndoStack((st) => {
      if (!st.length) return st;
      const last = st[st.length - 1];
      setLocalOverrides(last);
      setToast("Reverted last drag adjustment");
      return st.slice(0, -1);
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleUndo]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  const holidayDates = useMemo(() => p.doc.params.holidays.map((h) => h.date), [p.doc.params.holidays]);

  const groups = useMemo(() => {
    const q = (p.search ?? "").trim().toLowerCase();
    const machineFilter = p.machineNos?.length ? new Set(p.machineNos) : null;
    const loads = p.comp.final.machineLoad;

    return loads
      .filter((m) => !machineFilter || machineFilter.has(m.machineNo))
      .map((m) => {
        const jobs = p.data.jobs
          .filter((j) => {
            const effMachine = localOverrides[j.poNumber]?.machineNo ?? j.machineNo;
            if (effMachine !== m.machineNo) return false;
            if (!p.showCompleted && j.kind === "completed") return false;
            if (q) {
              const hay = `${j.poNumber} ${j.ko || ""} ${j.description} ${m.machineNo}`.toLowerCase();
              if (!hay.includes(q)) return false;
            }
            return true;
          })
          .map((j) => {
            const ov = localOverrides[j.poNumber];
            return ov ? { ...j, start: ov.start, end: ov.end, machineNo: ov.machineNo } : j;
          })
          .sort((a, b) => {
            const as = a.actualStart || a.start;
            const bs = b.actualStart || b.start;
            return as < bs ? -1 : as > bs ? 1 : 0;
          });
        return { machine: m, jobs };
      });
  }, [p.comp.final.machineLoad, p.data.jobs, p.machineNos, p.showCompleted, p.search, localOverrides]);

  const dailyLoads = useMemo(() => {
    const counts = Array.from({ length: range.days }, () => 0);
    for (const g of groups) {
      for (const j of g.jobs) {
        const s = Math.max(0, idx(j.actualStart || j.start));
        const e = Math.min(range.days - 1, idx(j.actualEnd || j.end));
        for (let d = s; d <= e; d++) counts[d] += 1;
      }
    }
    return counts;
  }, [groups, idx, range.days]);

  const kpis = useMemo(() => {
    const allJobs = groups.flatMap((g) => g.jobs);
    const totalTarget = allJobs.reduce((s, j) => s + j.qty, 0);
    const totalConfirmed = allJobs.reduce((s, j) => s + j.confirmed, 0);
    const avgUtil = groups.length
      ? Math.round((groups.reduce((s, g) => s + g.machine.utilization, 0) / groups.length) * 100)
      : 0;
    const urgentCount = allJobs.filter((j) => j.kind === "delayed" || j.overrunsMonth || j.conflict).length;
    return { activeLooms: groups.length, avgUtil, totalConfirmed, totalTarget, urgentCount };
  }, [groups]);

  const onDragStart = useCallback(
    (ev: ReactPointerEvent<HTMLDivElement>, job: GanttJob, mode: "move" | "left" | "right") => {
      if (compact) return;
      const startX = ev.clientX;
      const origStart = job.actualStart || job.start;
      const origEnd = job.actualEnd || job.end;
      const origDur = Math.max(1, isoToDays(origEnd) - isoToDays(origStart) + 1);

      const onUp = (upEv: PointerEvent) => {
        window.removeEventListener("pointerup", onUp);
        const dx = upEv.clientX - startX;
        const deltaDays = Math.round(dx / dw);
        if (deltaDays === 0) return;

        let newStart = origStart;
        let newEnd = origEnd;
        if (mode === "move") {
          newStart = addDaysIso(origStart, deltaDays);
          newEnd = addDaysIso(origEnd, deltaDays);
        } else if (mode === "right") {
          const nd = Math.max(1, origDur + deltaDays);
          newEnd = addDaysIso(origStart, nd - 1);
        } else if (mode === "left") {
          const shift = Math.min(origDur - 1, deltaDays);
          newStart = addDaysIso(origStart, shift);
        }

        setUndoStack((st) => [...st.slice(-19), localOverrides]);
        setLocalOverrides((prev) => ({
          ...prev,
          [job.poNumber]: { start: newStart, end: newEnd, machineNo: job.machineNo },
        }));
        p.onReschedule?.(job.poNumber, newStart, newEnd, job.machineNo);
        setToast(`Rescheduled PO ${job.poNumber}: ${dshort(newStart)} – ${dshort(newEnd)}`);
      };
      window.addEventListener("pointerup", onUp);
    },
    [compact, dw, localOverrides, p]
  );

  const showDayLabel = (i: number) => {
    if (p.view === "daily") return true;
    if (p.view === "weekly") return i % 2 === 0;
    return i % 5 === 0;
  };

  const currentBeaconDay = addDaysIso(range.start, Math.floor(todayIdx));

  return (
    <div className="ptcc-root">
      {!compact && (
        <>
          <div className="ptcc-glass ptcc-topbar">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: "50%",
                  background: "#06B6D4",
                  boxShadow: "0 0 12px #06B6D4",
                }}
              />
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase" }}>
                  Production Order Center
                </div>
                <div className="ptcc-mono" style={{ fontSize: 10, color: "#94A3B8" }}>
                  {dshort(range.start)} – {dshort(range.end)} · LIVE PRODUCTION ORDER/KNIT ORDER WARP KNIT|KPP
                </div>
              </div>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <div className="ptcc-seg">
                <button
                  type="button"
                  className={`ptcc-btn ${telemetryMode === "detailed" ? "active" : ""}`}
                  onClick={() => setTelemetryMode("detailed")}
                >
                  Detailed Gantt
                </button>
                <button
                  type="button"
                  className={`ptcc-btn ${telemetryMode === "swimlane" ? "active" : ""}`}
                  onClick={() => setTelemetryMode("swimlane")}
                >
                  Kinetic Swimlane + Load
                </button>
              </div>

              <button
                type="button"
                className={`ptcc-ctrl ${holo ? "holo-on" : ""}`}
                onClick={() => setHolo((h) => !h)}
              >
                3D Holo-Deck
              </button>

              <button
                type="button"
                className={`ptcc-ctrl ${playing ? "play-on" : ""}`}
                onClick={() => setPlaying((pl) => !pl)}
              >
                {playing ? "Pause Shift" : "Play Shift"}
              </button>

              <div className="ptcc-seg">
                {([1, 5, 15] as const).map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    className={`ptcc-btn ptcc-mono ${speed === sp ? "active" : ""}`}
                    onClick={() => setSpeed(sp)}
                  >
                    {sp}x
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="ptcc-ctrl"
                disabled={undoStack.length === 0}
                onClick={handleUndo}
              >
                Undo ({undoStack.length})
              </button>
            </div>
          </div>

          <div className="ptcc-kpis">
            <div className="ptcc-glass ptcc-kpi">
              <span className="ptcc-kpi-label">Active Looms</span>
              <span className="ptcc-kpi-val ptcc-mono">{kpis.activeLooms}</span>
            </div>
            <div className="ptcc-glass ptcc-kpi">
              <span className="ptcc-kpi-label">Avg Utilization %</span>
              <span className="ptcc-kpi-val ptcc-mono" style={{ color: "#10B981" }}>{kpis.avgUtil}%</span>
            </div>
            <div className="ptcc-glass ptcc-kpi">
              <span className="ptcc-kpi-label">Total Meterage Confirmed</span>
              <span className="ptcc-kpi-val ptcc-mono" style={{ color: "#67E8F9" }}>
                {kpis.totalConfirmed.toLocaleString()} m
              </span>
            </div>
            <div className="ptcc-glass ptcc-kpi">
              <span className="ptcc-kpi-label">Urgent / Conflict Alerts</span>
              <span className="ptcc-kpi-val ptcc-mono" style={{ color: kpis.urgentCount > 0 ? "#F43F5E" : "#10B981" }}>
                {kpis.urgentCount}
              </span>
            </div>
          </div>
        </>
      )}

      <div className={`ptcc-stage ${holo ? "holo" : ""}`}>
        <div className="ptcc-scroll" ref={scrollRef}>
          <div className="ptcc-canvas" style={{ minWidth: sidebarW + range.days * dw }}>
            {!compact && telemetryMode === "swimlane" && (
              <div className="ptcc-hist">
                <div className="ptcc-corner" style={{ width: sidebarW, minWidth: sidebarW }}>
                  <span>Daily Load Histogram</span>
                </div>
                <div className="ptcc-hist-bars">
                  {dailyLoads.map((cnt, i) => {
                    const maxL = Math.max(1, groups.length);
                    const pct = Math.round((cnt / maxL) * 100);
                    const h = Math.min(100, Math.round((cnt / (maxL + 1)) * 100));
                    const bg = cnt > maxL ? "#F43F5E" : cnt === maxL ? "#F59E0B" : "#06B6D4";
                    return (
                      <div key={i} className="ptcc-hist-col" style={{ width: dw, minWidth: dw }}>
                        <span className="ptcc-mono" style={{ fontSize: 9, color: "#64748B" }}>{pct}%</span>
                        <div className="ptcc-hist-bar" style={{ height: `${Math.max(4, h)}%`, background: bg }} />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Timeline Header */}
            <div className="ptcc-header">
              <div className="ptcc-corner" style={{ width: sidebarW, minWidth: sidebarW }}>
                <span>Production Order/Knit Order</span>
                <span className="ptcc-mono" style={{ color: "#06B6D4" }}>{range.days}D</span>
              </div>
              <div style={{ display: "flex" }}>
                {Array.from({ length: range.days }, (_, i) => {
                  const iso = addDaysIso(range.start, i);
                  const working = isWorkingDay(iso, p.doc.params.weekendCode, holidayDates);
                  const isToday = i === Math.floor(todayIdx);
                  return (
                    <div
                      key={iso}
                      className={`ptcc-day ${!working ? "off" : ""} ${isToday ? "today" : ""}`}
                      style={{ width: dw, minWidth: dw }}
                    >
                      {showDayLabel(i) ? <span className="ptcc-mono">{iso.slice(8, 10)}</span> : "·"}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Live Laser NOW Cursor */}
            <div className="ptcc-laser" style={{ left: sidebarW + todayIdx * dw }}>
              <div className="ptcc-beacon ptcc-mono">T {currentBeaconDay.slice(8, 10)}</div>
            </div>

            {/* Machine Groups */}
            {groups.map((g) => {
              const isCollapsed = (p.collapsed ?? []).includes(String(g.machine.machineNo));
              const mDowntime = p.doc.downtime.filter((d) => d.machineNo === g.machine.machineNo);
              const flagColor = g.machine.flag === "OVERLOAD" ? "#F43F5E" : g.machine.flag === "NEAR LIMIT" ? "#F59E0B" : "#10B981";

              return (
                <div key={g.machine.machineNo} className="ptcc-mgrp">
                  <div className="ptcc-mhead" onClick={() => p.onToggleMachine?.(g.machine.machineNo)}>
                    <div className="ptcc-mleft" style={{ width: sidebarW, minWidth: sidebarW }}>
                      <span style={{ fontWeight: 700, fontSize: 12 }}>
                        <span className="ptcc-mono" style={{ color: "#06B6D4", marginRight: 6 }}>
                          {isCollapsed ? "▶" : "▼"}
                        </span>
                        Machine {g.machine.machineNo}
                      </span>
                      <span
                        className="ptcc-mono"
                        style={{
                          fontSize: 10,
                          color: "#67E8F9",
                          background: "rgba(6,182,212,0.12)",
                          border: "1px solid rgba(6,182,212,0.28)",
                          padding: "1px 6px",
                          borderRadius: 4,
                        }}
                      >
                        {g.machine.gauge} · {g.machine.workingHours ?? 16}h
                      </span>
                    </div>
                    <div className="ptcc-mono" style={{ flex: 1, display: "flex", alignItems: "center", gap: 12, padding: "0 12px", fontSize: 11, color: "#94A3B8" }}>
                      <span>{g.jobs.length} Orders</span>
                      <span>Util: {Math.round(g.machine.utilization * 100)}%</span>
                      <span style={{ color: flagColor }}>{g.machine.flag}</span>
                    </div>
                  </div>

                  {!isCollapsed &&
                    (telemetryMode === "swimlane" ? (
                      <div className="ptcc-row" style={{ height: rowH + 6 }}>
                        <div className="ptcc-rleft" style={{ width: sidebarW, minWidth: sidebarW }}>
                          <span style={{ fontSize: 11, fontWeight: 600, color: "#67E8F9" }}>Single-Track Swimlane</span>
                          <span className="ptcc-mono" style={{ fontSize: 10, color: "#64748B" }}>{g.jobs.length} active</span>
                        </div>
                        <div className="ptcc-track">
                          {mDowntime.map((d) => {
                            const ds = Math.max(0, idx(d.start));
                            const de = Math.min(range.days - 1, idx(d.end));
                            if (de < ds) return null;
                            return (
                              <div
                                key={d.id}
                                className="ptcc-downtime"
                                style={{ left: ds * dw, width: (de - ds + 1) * dw }}
                                title={d.reason || "Machine Downtime"}
                              />
                            );
                          })}
                          {g.jobs.map((job) => {
                            const s = Math.max(0, idx(job.actualStart || job.start));
                            const e = Math.min(range.days - 1, Math.max(s, idx(job.actualEnd || job.end)));
                            const left = s * dw + 2;
                            const width = Math.max(dw - 4, (e - s + 1) * dw - 4);
                            const simPct = calcSimPct(job, s, e, simOffset);
                            const isUrgent = job.kind === "delayed" || job.overrunsMonth || job.conflict;
                            const isDone = job.kind === "completed" || simPct >= 100;
                            const fillBg = isUrgent
                              ? "linear-gradient(90deg, rgba(244,63,94,0.25), rgba(244,63,94,0.52))"
                              : isDone
                                ? "linear-gradient(90deg, rgba(16,185,129,0.25), rgba(16,185,129,0.52))"
                                : "linear-gradient(90deg, rgba(6,182,212,0.22), rgba(6,182,212,0.48))";
                            const waveColor = isUrgent ? "#F43F5E" : isDone ? "#10B981" : "#06B6D4";
                            return (
                              <div
                                key={job.poNumber}
                                className={`ptcc-bar ${isUrgent ? "urgent" : ""} ${isDone ? "done" : ""} ${p.selected === job.poNumber ? "sel" : ""}`}
                                style={{ left, width, height: Math.max(28, rowH - 12) }}
                                onClick={() => p.onSelect?.(job.poNumber)}
                              >
                                <div className="ptcc-fill" style={{ width: `${simPct}%` }}>
                                  <div style={{ position: "absolute", inset: 0, background: fillBg }} />
                                  <svg className="ptcc-wave" viewBox="0 0 20 40" preserveAspectRatio="none">
                                    <path d="M10,0 Q18,10 10,20 T10,40 L0,40 L0,0 Z" fill={waveColor} fillOpacity="0.48" />
                                  </svg>
                                </div>
                                <div className="ptcc-bar-content">
                                  <span className="ptcc-mono" style={{ fontSize: 10, fontWeight: 700 }}>{job.poNumber}</span>
                                  <span className="ptcc-mono" style={{ fontSize: 10 }}>{simPct}%</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="ptcc-rows-wrap">
                        {g.jobs.length > 1 && (
                          <svg
                            className="ptcc-dep-svg"
                            style={{ left: sidebarW, width: range.days * dw, height: g.jobs.length * rowH }}
                          >
                            {g.jobs.slice(0, -1).map((prevJob, i) => {
                              const nextJob = g.jobs[i + 1];
                              const ps = Math.max(0, idx(prevJob.actualStart || prevJob.start));
                              const pe = Math.min(range.days - 1, Math.max(ps, idx(prevJob.actualEnd || prevJob.end)));
                              const ns = Math.max(0, idx(nextJob.actualStart || nextJob.start));
                              const x1 = (pe + 1) * dw - 4;
                              const y1 = i * rowH + rowH / 2;
                              const x2 = ns * dw + 4;
                              const y2 = (i + 1) * rowH + rowH / 2;
                              const cx1 = x1 + Math.max(18, Math.abs(x2 - x1) * 0.4);
                              const cx2 = x2 - Math.max(18, Math.abs(x2 - x1) * 0.4);
                              const pathD = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;
                              const pktColor = nextJob.kind === "delayed" || nextJob.overrunsMonth || nextJob.conflict ? "#F43F5E" : "#06B6D4";
                              return (
                                <g key={`${prevJob.poNumber}-${nextJob.poNumber}`}>
                                  <path d={pathD} className="ptcc-dep-curve" stroke={pktColor} />
                                  <circle r="5" fill={pktColor} fillOpacity="0.25">
                                    <animateMotion dur="2.4s" repeatCount="indefinite" path={pathD} />
                                  </circle>
                                  <circle r="2.6" fill="#F8FAFC">
                                    <animateMotion dur="2.4s" repeatCount="indefinite" path={pathD} />
                                  </circle>
                                </g>
                              );
                            })}
                          </svg>
                        )}
                        {g.jobs.map((job) => (
                          <OrderRow
                            key={job.poNumber}
                            job={job}
                            gauge={g.machine.gauge}
                            start={idx(job.actualStart || job.start)}
                            end={idx(job.actualEnd || job.end)}
                            dayWidth={dw}
                            rowH={rowH}
                            days={range.days}
                            selected={p.selected === job.poNumber}
                            compact={compact}
                            sidebarW={sidebarW}
                            simOffsetDays={simOffset}
                            onSelect={p.onSelect}
                            onDragStart={onDragStart}
                          />
                        ))}
                      </div>
                    ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {toast && (
        <div
          className="ptcc-mono"
          style={{
            position: "fixed",
            bottom: 18,
            right: 18,
            background: "rgba(17,24,39,0.96)",
            border: "1px solid #06B6D4",
            color: "#67E8F9",
            padding: "8px 14px",
            borderRadius: 8,
            fontSize: 12,
            zIndex: 60,
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export function GanttLegend() {
  return (
    <div className="ptcc-legend ptcc-mono">
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: 3, background: "#06B6D4" }} /> Scheduled
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: 3, background: "#10B981" }} /> Done
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: 3, background: "#F43F5E" }} /> Urgent / Delayed
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <span style={{ width: 10, height: 10, borderRadius: 3, background: "#F59E0B" }} /> Conflict / Manual (M)
      </span>
    </div>
  );
}
