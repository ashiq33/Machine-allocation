// Shared types for the Production Planning & Machine Allocation module.
// Everything in src/lib/planning is plain TypeScript (no React) so the allocation
// logic can be tested on its own and reused by the UI, the Excel export and the database layer.

export type MatchLevel = "GAUGE" | "BAR+GAUGE";
export type OrderStatus = "Not started" | "In progress" | "Completed" | "";
export type AllocationState = "ALLOCATED" | "COMPLETED" | "UNALLOCATED";

/** One row of the Machines sheet (machine master). */
export interface MachineDef {
  machineNo: number;
  /** e.g. "2BAR 28G" - the "Bar & Gauge (source group)" column in the workbook. */
  group: string;
  gauge: string; // "28G"
  bar: string; // "2BAR"
  /** Optional per-machine override of available production days (blank in workbook = default). */
  availDays: number | null;
  /** Optional per-machine efficiency override (blank in workbook = default). */
  efficiency: number | null;
  active: boolean;
  /** Daily operating hours of this machine: 24 or 16. null = not configured: the plan default (Parameters "hours per production day", 16 h) applies. */
  workingHours: 16 | 24 | null;
  /** Position in the workbook's machine list. It decides tie-breaking, so it must be kept. */
  sortOrder: number;
}

/** The "Parameters" sheet. */
export interface Holiday {
  date: string; // ISO
  name: string;
}

export interface PlanParams {
  hoursPerDay: number; // C5  = 16
  defaultDays: number; // C6  = 26
  defaultEfficiency: number; // C7  = 1
  planStart: string; // C8  ISO date (first day of production month)
  weekendCode: number; // C9  WORKDAY.INTL weekend code (16 = Friday off)
  matchLevel: MatchLevel; // C10
  stickinessHours: number; // C11 same-material credit (hours)
  overloadThreshold: number; // C12
  warnThreshold: number; // C13
  hoursTolerance: number; // C14
  planEnd: string; // C19 ISO date (last day of month)
  /** Public / factory holidays: no production on these dates (WORKDAY.INTL holidays argument). */
  holidays: Holiday[];
  /** When true, "available days" is recalculated from the calendar (weekly day off + holidays) whenever dates / holidays change. */
  autoDays: boolean;
  /** Workbook rule in Orders!W: remaining <= 50 m counts as Completed. */
  completedToleranceM: number;
  expectedMachines: number; // C15
  expected28: number; // C16
  expected32: number; // C17
  expected22: number; // C18
}

/** One production order, after the Sheet1 formulas have been applied. */
export interface OrderInput {
  /** 1-based line number = row order in the uploaded sheet. */
  line: number;
  poNumber: string;
  materialCode: string;
  description: string;
  greigeId: string;
  /** Meters per 16-hour day (from Production PDAY), null if the greige is not in the rate table. */
  rate: number | null;
  qty: number | null;
  /** "2BAR 28G" (trimmed). Empty when the description has no BAR/gauge text. */
  barGauge: string;
  /** Actual production confirmed in metres (Orders column T). */
  confirmedQty: number;
  /** Manual machine (Orders column U). null = automatic. */
  lockedMachine: number | null;
  /** Orders column O. null = default 2. Decimals allowed (used by "reorder"). */
  priority: number | null;
  /** Orders column N (ISO date). null = none. */
  dueDate: string | null;
  /** Optional manual sort key (used by reordering). null = workbook formula. */
  sortKeyOverride: number | null;
}

export interface OrderResult {
  line: number;
  poNumber: string;
  materialCode: string;
  greigeId: string;
  description: string;
  barGauge: string;
  gauge: string;
  bar: string;
  rate: number | null;
  qty: number | null;
  confirmedQty: number;
  remainingQty: number | null;
  status: OrderStatus;
  /** Orders!K - hours for the REMAINING quantity. */
  runHours: number | null;
  /** Orders!X - hours for the full order quantity. */
  fullHours: number | null;
  /** Orders!L - hours parsed back from the "x day y hours" text. */
  sourceHours: number | null;
  dayRequiredText: string;
  hoursCheck: "OK" | "CHECK" | "";
  flags: string;
  allocatable: boolean;
  rank: number;
  /** Workbook sort key (Orders!R) - lower runs first. */
  sortKey: number;
  state: AllocationState;
  machineNo: number | null;
  /** Machine locked by the user (manual), copied from the input. */
  lockedMachine: number | null;
  startHours: number | null;
  endHours: number | null;
  seqOnMachine: number | null;
  changeover: boolean;
  startDate: string | null;
  endDate: string | null;
  finishesWithinMonth: "Yes" | "LATE" | "";
  priority: number | null;
  dueDate: string | null;
  note: string;
  /** Legacy order (KO) of this PO from the PO->KO mapping; "" when there is no mapping. */
  ko: string;
  /** Meters per hour of this material (rate per 16-hour day / 16). */
  ratePerHour: number | null;
  /** Standard 24-hour capacity of the material = Mtr/Day. */
  standardDailyM: number | null;
  /** Daily capacity in meters on the assigned machine = meters per hour x the machine's operating hours (24 h / 16 h). */
  dailyCapacityM: number | null;
}

export interface MachineLoadRow {
  machineNo: number;
  group: string;
  gauge: string;
  orders: number;
  allocatedQty: number;
  loadHours: number;
  capacityHours: number;
  utilization: number;
  flag: "IDLE - no orders" | "OVERLOAD" | "NEAR LIMIT" | "OK";
  idleHours: number;
  excessHours: number;
  /** Operating hours per day in effect for this machine (24 or 16). */
  workingHours: number;
  /** true = set explicitly for this machine; false = plan default. */
  workingHoursSet: boolean;
  /** Average meters per hour of the materials allocated to the machine (null when nothing is allocated). */
  avgMetersPerHour: number | null;
  /** Monthly capacity / remaining capacity expressed in meters of the allocated mix (null when nothing is allocated). */
  capacityMeters: number | null;
  remainingMeters: number | null;
  changeovers: number;
  lastFinish: string | null;
  finishesWithinMonth: "Yes" | "LATE" | "";
}

export interface GaugeSummaryRow {
  gauge: string;
  orders: number;
  demandHours: number;
  machines: number;
  capacityHours: number;
  requiredUtil: number;
  allocatedHours: number;
  allocatedUtil: number;
  unallocatedHours: number;
  idleHours: number;
  maxUtil: number;
  minUtil: number;
  spread: number;
}

export interface EngineInput {
  params: PlanParams;
  machines: MachineDef[];
  orders: OrderInput[];
}

export interface EngineResult {
  orders: OrderResult[];
  machineLoad: MachineLoadRow[];
  gaugeSummary: GaugeSummaryRow[];
  totals: {
    poCount: number;
    totalOrderQty: number;
    totalConfirmedQty: number;
    totalRemainingQty: number;
    totalAllocatedQty: number;
    totalLoadHours: number;
    totalCapacityHours: number;
    utilization: number;
    completed: number;
    inProgress: number;
    notStarted: number;
    unallocated: number;
    late: number;
    changeovers: number;
  };
}

export interface RateRow {
  greigeId: string;
  mtrPerDay: number; // "Mtr/Day" in Production PDAY (24-hour basis)
}

export interface PoKoRow {
  legacyNo: string; // KnitOrder in the production upload
  poNumber: string; // Production Ord.
}

export interface RollRow {
  rollId: string;
  knitOrder: string;
  poNumber: string; // resolved through PO->KO (blank when not found)
  mtrs: number;
  kg: number;
  machineNo: number | null;
  prodDate: string | null; // ISO
}

export interface RawOrderRow {
  materialCode: string;
  poNumber: string;
  description: string;
  qty: number | null;
}

export interface ValidationIssue {
  severity: "error" | "warning" | "info";
  sheet: string;
  row: number | null;
  field: string;
  message: string;
}
