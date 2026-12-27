import type { Role } from "../types";

export type AccessLevel = "none" | "view" | "full";

export type ModuleKey =
  | "dashboard"
  | "planning"
  | "orders"
  | "uploads"
  | "gantt"
  | "machines"
  | "plan_reports"
  | "plans"
  | "settings"
  | "daily"
  | "daily_entry"
  | "analytics"
  | "stock"
  | "stock_reconciliation";

export type UserPermissions = Partial<Record<ModuleKey, AccessLevel>>;

export interface ModuleDef {
  key: ModuleKey;
  label: string;
  group: "Planning" | "Daily Reports & Stock";
  route: string;
  hint?: string;
}

export const MODULE_DEFS: ModuleDef[] = [
  { key: "dashboard", label: "Dashboard", group: "Planning", route: "/" },
  { key: "planning", label: "Production Planning", group: "Planning", route: "/planning" },
  { key: "orders", label: "Order Management", group: "Planning", route: "/orders" },
  { key: "uploads", label: "Order & Production Uploads", group: "Planning", route: "/upload", hint: "Order Upload, Production Upload & Data Management" },
  { key: "gantt", label: "Gantt Chart", group: "Planning", route: "/planning/gantt" },
  { key: "machines", label: "Machine Allocation", group: "Planning", route: "/machines", hint: "Includes Allocation Results" },
  { key: "plan_reports", label: "Reports", group: "Planning", route: "/plan-reports" },
  { key: "plans", label: "Production History", group: "Planning", route: "/plans" },
  { key: "settings", label: "Settings & User Roles", group: "Planning", route: "/settings" },
  { key: "daily", label: "Daily Dashboard & History", group: "Daily Reports & Stock", route: "/daily" },
  { key: "daily_entry", label: "Create Report & Excel Import", group: "Daily Reports & Stock", route: "/reports/new" },
  { key: "analytics", label: "Daily Analytics", group: "Daily Reports & Stock", route: "/analytics" },
  { key: "stock", label: "Stock Overview", group: "Daily Reports & Stock", route: "/stock" },
  {
    key: "stock_reconciliation",
    label: "APM–SAP Reconciliation",
    group: "Daily Reports & Stock",
    route: "/stock-reconciliation",
    hint: "View = Search & print labels only · Full = Upload, clear, export & snapshots"
  }
];

export function defaultPermissionsForRole(role: Role): Record<ModuleKey, AccessLevel> {
  if (role === "admin") {
    return {
      dashboard: "full",
      planning: "full",
      orders: "full",
      uploads: "full",
      gantt: "full",
      machines: "full",
      plan_reports: "full",
      plans: "full",
      settings: "full",
      daily: "full",
      daily_entry: "full",
      analytics: "full",
      stock: "full",
      stock_reconciliation: "full"
    };
  }
  if (role === "boss") {
    return {
      dashboard: "view",
      planning: "full",
      orders: "view",
      uploads: "none",
      gantt: "full",
      machines: "full",
      plan_reports: "view",
      plans: "view",
      settings: "none",
      daily: "view",
      daily_entry: "none",
      analytics: "view",
      stock: "view",
      stock_reconciliation: "full"
    };
  }
  // Default "user": ONLY APM-SAP Reconciliation (View = search & print labels only)
  return {
    dashboard: "none",
    planning: "none",
    orders: "none",
    uploads: "none",
    gantt: "none",
    machines: "none",
    plan_reports: "none",
    plans: "none",
    settings: "none",
    daily: "none",
    daily_entry: "none",
    analytics: "none",
    stock: "none",
    stock_reconciliation: "view"
  };
}

export function resolvePermissions(role: Role, raw?: UserPermissions | null): Record<ModuleKey, AccessLevel> {
  const defaults = defaultPermissionsForRole(role);
  if (!raw || typeof raw !== "object" || Object.keys(raw).length === 0) {
    return defaults;
  }
  const out: Record<ModuleKey, AccessLevel> = { ...defaults };
  for (const def of MODULE_DEFS) {
    const val = raw[def.key];
    if (val === "none" || val === "view" || val === "full") {
      out[def.key] = val;
    }
  }
  return out;
}

export function getAccess(role: Role, raw: UserPermissions | null | undefined, key: ModuleKey): AccessLevel {
  return resolvePermissions(role, raw)[key];
}

export function canViewModule(role: Role, raw: UserPermissions | null | undefined, key: ModuleKey): boolean {
  const level = getAccess(role, raw, key);
  return level === "view" || level === "full";
}

export function canFullModule(role: Role, raw: UserPermissions | null | undefined, key: ModuleKey): boolean {
  return getAccess(role, raw, key) === "full";
}

export function firstAllowedRoute(role: Role, raw: UserPermissions | null | undefined): string {
  const resolved = resolvePermissions(role, raw);
  for (const def of MODULE_DEFS) {
    if (resolved[def.key] === "view" || resolved[def.key] === "full") {
      return def.route;
    }
  }
  return "/restricted";
}

export function summarizePermissions(role: Role, raw?: UserPermissions | null): string {
  const resolved = resolvePermissions(role, raw);
  const vals = MODULE_DEFS.map(d => resolved[d.key]);
  const viewCount = vals.filter(v => v === "view").length;
  const fullCount = vals.filter(v => v === "full").length;
  if (fullCount === MODULE_DEFS.length) return "All pages (Full)";
  if (viewCount === 1 && fullCount === 0 && resolved.stock_reconciliation === "view") {
    return "Label print only";
  }
  if (viewCount === 0 && fullCount === 0) return "No access";
  const parts: string[] = [];
  if (fullCount > 0) parts.push(`${fullCount} full`);
  if (viewCount > 0) parts.push(`${viewCount} view`);
  return parts.join(" · ");
}
