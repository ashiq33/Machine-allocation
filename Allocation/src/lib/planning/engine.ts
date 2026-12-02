// Allocation engine: a line-by-line port of the workbook's Orders -> Engine -> Allocation ->
// Machine Load sheets. Nothing here is a new algorithm: every rule maps to a workbook formula
// (the formula location is noted in the comments).
import type {
  AllocationState, EngineInput, EngineResult, GaugeSummaryRow, MachineLoadRow, OrderInput, OrderResult, OrderStatus, PlanParams
} from "./types.ts";
import { addDaysIso, excelSerial, workdayIntl } from "./dates.ts";
import { barOf, dayRequiredText, gaugeOf, hoursFromDayText } from "./derive.ts";

const BIG = 1e9; // "not eligible" score in Engine block A
const LOCK_SCORE = -1000000; // forced score for a manually locked machine

/** Operating hours per day of a machine: its own 24 h / 16 h setting, or the plan default (16 h in the workbook). */
export function machineHours(params: PlanParams, m: { workingHours?: 16 | 24 | null }): number {
  return m.workingHours === 16 || m.workingHours === 24 ? m.workingHours : params.hoursPerDay;
}

export function machineCapacity(params: PlanParams, m: { availDays: number | null; efficiency: number | null; workingHours?: 16 | 24 | null }): number {
  // Machines!G =IF(E<>"",E,default days) * hours per day * IF(F<>"",F,default efficiency)
  // The hours per day are now per machine: capacity(24 h) x (selected hours / 24) is exactly days x selected hours x efficiency.
  return (m.availDays !== null ? m.availDays : params.defaultDays) * machineHours(params, m) * (m.efficiency !== null ? m.efficiency : params.defaultEfficiency);
}

interface Prepared {
  input: OrderInput;
  gauge: string;
  bar: string;
  remaining: number | null;
  status: OrderStatus;
  runHours: number | null;
  fullHours: number | null;
  dayText: string;
  sourceHours: number | null;
  hoursCheck: "OK" | "CHECK" | "";
  flags: string;
  allocatable: boolean;
  key: number;
  rank: number;
}

export function runAllocation(inp: EngineInput): EngineResult {
  const { params } = inp;
  const machines = inp.machines.filter(m => m.active).slice().sort((a, b) => a.sortOrder - b.sortOrder);
  const hpd = params.hoursPerDay;
  const gaugeCount = new Map<string, number>();
  const barGaugeCount = new Map<string, number>();
  for (const m of machines) {
    gaugeCount.set(m.gauge, (gaugeCount.get(m.gauge) ?? 0) + 1);
    const k = m.gauge + "|" + m.bar;
    barGaugeCount.set(k, (barGaugeCount.get(k) ?? 0) + 1);
  }

  // ---- Orders sheet --------------------------------------------------------------------
  const prepared: Prepared[] = inp.orders.map(o => {
    const gauge = gaugeOf(o.barGauge);
    const bar = barOf(o.barGauge);
    const qtyOk = o.qty !== null && Number.isFinite(o.qty);
    const t = Number.isFinite(o.confirmedQty) ? o.confirmedQty : 0;
    // V = MAX(0, F - T)
    const remaining = qtyOk ? Math.max(0, (o.qty as number) - t) : null;
    // W = status
    let status: OrderStatus = "";
    if (remaining !== null) status = remaining <= params.completedToleranceM ? "Completed" : t > 0 ? "In progress" : "Not started";
    const rateOk = o.rate !== null && Number.isFinite(o.rate) && (o.rate as number) > 0;
    // K = V/E*16 ; X = F/E*16
    const runHours = rateOk && remaining !== null ? (remaining / (o.rate as number)) * hpd : null;
    const fullHours = rateOk && qtyOk ? ((o.qty as number) / (o.rate as number)) * hpd : null;
    const dayText = rateOk && qtyOk ? dayRequiredText(o.qty as number, o.rate as number, hpd) : "";
    const sourceHours = dayText === "" ? null : hoursFromDayText(dayText, hpd);
    let hoursCheck: "OK" | "CHECK" | "" = "";
    if (fullHours !== null && sourceHours !== null) hoursCheck = Math.abs(fullHours - sourceHours) <= params.hoursTolerance ? "OK" : "CHECK";
    // Q = allocatable
    const machineForGauge = gauge !== "" && (gaugeCount.get(gauge) ?? 0) > 0;
    const machineForBar = params.matchLevel === "GAUGE" ? true : bar === "" || (barGaugeCount.get(gauge + "|" + bar) ?? 0) > 0;
    const allocatable = status !== "Completed" && gauge !== "" && runHours !== null && machineForGauge && machineForBar;
    // P = data flags
    let flags = "";
    if (o.barGauge === "") flags += "No bar/gauge. ";
    if (!qtyOk) flags += "No qty. ";
    if (!rateOk) flags += "No rate/runtime. ";
    if (gauge !== "" && !machineForGauge) flags += "No machine of this gauge. ";
    if (params.matchLevel === "BAR+GAUGE" && bar !== "" && gauge !== "" && (barGaugeCount.get(gauge + "|" + bar) ?? 0) === 0) flags += "No machine with this bar+gauge. ";
    if (hoursCheck === "CHECK") flags += "Hours differ from source text. ";
    flags = flags.trim();
    // R = sort key (in-progress first, then priority, then due date, then file order)
    let key: number;
    if (o.sortKeyOverride !== null && Number.isFinite(o.sortKeyOverride)) key = o.sortKeyOverride;
    else {
      const pri = t > 0 ? 0 : o.priority !== null ? o.priority : 2;
      const due = o.dueDate ? excelSerial(o.dueDate) : 99999;
      key = pri * 1e9 + due * 1e3 + o.line;
    }
    return { input: o, gauge, bar, remaining, status, runHours, fullHours, dayText, sourceHours, hoursCheck, flags, allocatable, key, rank: 0 };
  });

  // S = sequence rank (COUNTIF(keys < key)+1). Ties are broken by file order so ranks stay unique.
  const sorted = prepared.slice().sort((a, b) => (a.key !== b.key ? a.key - b.key : a.input.line - b.input.line));
  sorted.forEach((p, i) => { p.rank = i + 1; });

  // ---- Engine sheet --------------------------------------------------------------------
  const load: number[] = machines.map(() => 0);
  const lastMat: string[] = machines.map(() => "");
  const seqCount: number[] = machines.map(() => 0);
  const assign = new Map<number, { mi: number; start: number; end: number; changeover: boolean; seq: number }>();
  for (const p of sorted) {
    if (!p.allocatable) continue; // Engine!E = "" -> no assignment, hours 0
    const o = p.input;
    let best = BIG;
    let bestIdx = -1;
    for (let i = 0; i < machines.length; i++) {
      const m = machines[i];
      let score = BIG;
      const eligible = m.gauge === p.gauge && (params.matchLevel === "GAUGE" || p.bar === "" || m.bar === p.bar);
      if (eligible) {
        // Machines that run 24 h have more capacity per day than 16 h machines, so the load is compared relative to the operating hours
        // (factor 1 for machines on the default hours, which keeps the workbook result unchanged).
        const rel = params.hoursPerDay / machineHours(params, m);
        score = o.lockedMachine !== null && o.lockedMachine === m.machineNo ? LOCK_SCORE : (load[i] - (lastMat[i] === o.materialCode ? params.stickinessHours : 0)) * rel;
      }
      if (score < best) { best = score; bestIdx = i; } // strict "<" keeps the first machine on ties (MATCH(...,0))
    }
    if (bestIdx < 0 || best >= 1e8) continue;
    const hours = p.runHours as number;
    const start = load[bestIdx];
    const end = start + hours;
    const changeover = lastMat[bestIdx] !== "" && lastMat[bestIdx] !== o.materialCode;
    load[bestIdx] = end;
    lastMat[bestIdx] = o.materialCode;
    seqCount[bestIdx] += 1;
    assign.set(o.line, { mi: bestIdx, start, end, changeover, seq: seqCount[bestIdx] });
  }

  // ---- Allocation sheet -----------------------------------------------------------------
  const base = addDaysIso(params.planStart, -1);
  const holidays = (params.holidays ?? []).map(h => h.date);
  const results: OrderResult[] = prepared.map(p => {
    const o = p.input;
    const a = assign.get(o.line);
    let state: AllocationState = "UNALLOCATED";
    if (p.status === "Completed") state = "COMPLETED";
    else if (a) state = "ALLOCATED";
    let startDate: string | null = null;
    let endDate: string | null = null;
    let within: "Yes" | "LATE" | "" = "";
    if (a) {
      const mh = machineHours(params, machines[a.mi]); // a 24 h machine finishes in fewer days than a 16 h machine
      startDate = workdayIntl(base, Math.floor(a.start / mh) + 1, params.weekendCode, holidays);
      endDate = workdayIntl(base, Math.max(1, Math.ceil(a.end / mh)), params.weekendCode, holidays);
      within = endDate <= params.planEnd ? "Yes" : "LATE";
    }
    const res: OrderResult = {
      line: o.line, poNumber: o.poNumber, materialCode: o.materialCode, greigeId: o.greigeId, description: o.description,
      barGauge: o.barGauge, gauge: p.gauge, bar: p.bar, rate: o.rate, qty: o.qty, confirmedQty: o.confirmedQty,
      remainingQty: p.remaining, status: p.status, runHours: p.runHours, fullHours: p.fullHours, sourceHours: p.sourceHours,
      dayRequiredText: p.dayText, hoursCheck: p.hoursCheck, flags: p.flags, allocatable: p.allocatable, rank: p.rank, sortKey: p.key, state,
      machineNo: a ? machines[a.mi].machineNo : null, lockedMachine: o.lockedMachine,
      startHours: a ? a.start : null, endHours: a ? a.end : null, seqOnMachine: a ? a.seq : null, changeover: a ? a.changeover : false,
      startDate, endDate, finishesWithinMonth: within, priority: o.priority, dueDate: o.dueDate, note: "", ko: "",
      ratePerHour: o.rate !== null && o.rate > 0 ? o.rate / hpd : null, standardDailyM: o.rate !== null && o.rate > 0 ? (o.rate / hpd) * 24 : null,
      dailyCapacityM: o.rate !== null && o.rate > 0 && a ? (o.rate / hpd) * machineHours(params, machines[a.mi]) : null
    };
    return res;
  });

  // ---- Machine Load sheet --------------------------------------------------------------
  const byMachine = new Map<number, OrderResult[]>();
  for (const r of results) {
    if (r.state === "ALLOCATED" && r.machineNo !== null) {
      const arr = byMachine.get(r.machineNo) ?? [];
      arr.push(r);
      byMachine.set(r.machineNo, arr);
    }
  }
  const machineLoad: MachineLoadRow[] = machines.map(m => {
    const arr = byMachine.get(m.machineNo) ?? [];
    const orders = arr.length;
    const allocatedQty = arr.reduce((s, r) => s + (r.remainingQty ?? 0), 0);
    const loadHours = arr.reduce((s, r) => s + (r.runHours ?? 0), 0);
    const cap = machineCapacity(params, m);
    const util = cap > 0 ? loadHours / cap : 0;
    let flag: MachineLoadRow["flag"] = "OK";
    if (orders === 0) flag = "IDLE - no orders";
    else if (util > params.overloadThreshold) flag = "OVERLOAD";
    else if (util > params.warnThreshold) flag = "NEAR LIMIT";
    let last: string | null = null;
    for (const r of arr) if (r.endDate && (last === null || r.endDate > last)) last = r.endDate;
    const avgMph = orders > 0 && loadHours > 0 ? allocatedQty / loadHours : null;
    return {
      machineNo: m.machineNo, group: m.group, gauge: m.gauge, orders, allocatedQty, loadHours, capacityHours: cap, utilization: util, flag,
      idleHours: Math.max(0, cap - loadHours), excessHours: Math.max(0, loadHours - cap),
      workingHours: machineHours(params, m), workingHoursSet: m.workingHours === 16 || m.workingHours === 24, avgMetersPerHour: avgMph,
      capacityMeters: avgMph === null ? null : avgMph * cap, remainingMeters: avgMph === null ? null : avgMph * Math.max(0, cap - loadHours),
      changeovers: arr.reduce((s, r) => s + (r.changeover ? 1 : 0), 0), lastFinish: last,
      finishesWithinMonth: orders === 0 || last === null ? "" : last <= params.planEnd ? "Yes" : "LATE"
    };
  });

  // ---- Demand vs capacity by gauge ------------------------------------------------------
  const gaugeList: string[] = [];
  for (const m of machines) if (gaugeList.indexOf(m.gauge) < 0) gaugeList.push(m.gauge);
  for (const r of results) if (r.gauge !== "" && gaugeList.indexOf(r.gauge) < 0) gaugeList.push(r.gauge);
  const wanted = ["28G", "32G", "22G"];
  gaugeList.sort((a, b) => {
    const ia = wanted.indexOf(a), ib = wanted.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const gaugeSummary: GaugeSummaryRow[] = gaugeList.map(g => {
    const rows = results.filter(r => r.gauge === g && r.status !== "Completed");
    const demand = results.filter(r => r.gauge === g).reduce((s, r) => s + (r.runHours ?? 0), 0);
    const ms = machineLoad.filter(m => m.gauge === g);
    const cap = ms.reduce((s, m) => s + m.capacityHours, 0);
    const alloc = ms.reduce((s, m) => s + m.loadHours, 0);
    const utils = ms.map(m => m.utilization);
    const maxU = utils.length ? Math.max(...utils) : 0;
    const minU = utils.length ? Math.min(...utils) : 0;
    return {
      gauge: g, orders: rows.length, demandHours: demand, machines: ms.length, capacityHours: cap,
      requiredUtil: cap > 0 ? demand / cap : 0, allocatedHours: alloc, allocatedUtil: cap > 0 ? alloc / cap : 0,
      unallocatedHours: demand - alloc, idleHours: Math.max(0, cap - alloc), maxUtil: maxU, minUtil: minU, spread: maxU - minU
    };
  });

  // ---- Notes (Allocation!L text) --------------------------------------------------------
  const utilByMachine = new Map<number, MachineLoadRow>();
  for (const m of machineLoad) utilByMachine.set(m.machineNo, m);
  for (const r of results) {
    if (r.state === "COMPLETED") { r.note = "Completed - confirmed production covers the order qty; released from machine and excluded from load"; continue; }
    if (r.state === "UNALLOCATED") { r.note = "NOT ALLOCATED: " + r.flags; continue; }
    const ml = utilByMachine.get(r.machineNo as number) as MachineLoadRow;
    let n = `Gauge match ${r.gauge}${params.matchLevel === "BAR+GAUGE" ? " (bar rule on)" : " (any bar)"}; `;
    n += r.lockedMachine !== null && r.lockedMachine === r.machineNo
      ? `MANUAL: locked to machine ${r.lockedMachine}`
      : `least-loaded eligible machine (${Math.round(r.startHours as number)} h already planned)`;
    if (r.changeover) n += "; changeover from previous material";
    else if ((r.seqOnMachine as number) > 1) n += "; same material as previous job - no changeover";
    if (ml.utilization > params.overloadThreshold) n += "; WARNING machine over capacity";
    if (r.finishesWithinMonth === "LATE") n += "; LATE - finishes after month end";
    if (r.status === "In progress") n += `; IN PROGRESS - remaining ${Math.round(r.remainingQty as number)} m`;
    if ((r.runHours as number) > ml.capacityHours) n += "; SPLIT REQUIRED (order exceeds one machine capacity)";
    r.note = n;
  }

  // ---- Totals --------------------------------------------------------------------------
  const sum = (f: (r: OrderResult) => number) => results.reduce((s, r) => s + f(r), 0);
  const totalLoad = machineLoad.reduce((s, m) => s + m.loadHours, 0);
  const totalCap = machineLoad.reduce((s, m) => s + m.capacityHours, 0);
  const totals = {
    poCount: results.length,
    totalOrderQty: sum(r => r.qty ?? 0),
    totalConfirmedQty: sum(r => r.confirmedQty),
    totalRemainingQty: sum(r => r.remainingQty ?? 0),
    totalAllocatedQty: machineLoad.reduce((s, m) => s + m.allocatedQty, 0),
    totalLoadHours: totalLoad,
    totalCapacityHours: totalCap,
    utilization: totalCap > 0 ? totalLoad / totalCap : 0,
    completed: results.filter(r => r.status === "Completed").length,
    inProgress: results.filter(r => r.status === "In progress").length,
    notStarted: results.filter(r => r.status === "Not started").length,
    unallocated: results.filter(r => r.state === "UNALLOCATED").length,
    late: results.filter(r => r.finishesWithinMonth === "LATE").length,
    changeovers: machineLoad.reduce((s, m) => s + m.changeovers, 0)
  };
  return { orders: results, machineLoad, gaugeSummary, totals };
}
