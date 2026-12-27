import { useState } from "react";
import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import {
  Activity, BarChart3, CalendarRange, ChevronsLeft, ChevronsRight, ClipboardList, Cpu, Database, Factory, FilePlus2, FileSpreadsheet, History,
  LayoutDashboard, ListChecks, LogOut, Menu, Settings, ShieldCheck, Upload, Warehouse
} from "lucide-react";
import type { Role } from "./types";
import type { ModuleKey, UserPermissions } from "./lib/permissions";
import { canFullModule, canViewModule } from "./lib/permissions";
import { NoticeToast } from "./planning/ui";
import { usePlan } from "./planning/PlanContext";

type IconType = (props: { size?: number }) => ReactNode;
interface NavItem { to: string; label: string; icon: IconType; module: ModuleKey; requireFull?: boolean; end?: boolean }

const PLANNING_NAV: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, module: "dashboard", end: true },
  { to: "/planning", label: "Production Planning", icon: CalendarRange, module: "planning", end: true },
  { to: "/orders", label: "Order Management", icon: FileSpreadsheet, module: "orders" },
  { to: "/upload", label: "Order Upload", icon: Upload, module: "uploads" },
  { to: "/production-upload", label: "Production Upload", icon: FilePlus2, module: "uploads" },
  { to: "/planning/gantt", label: "Gantt Chart", icon: BarChart3, module: "gantt" },
  { to: "/machines", label: "Machine Allocation", icon: Cpu, module: "machines" },
  { to: "/allocation", label: "Allocation Results", icon: ListChecks, module: "machines" },
  { to: "/plan-reports", label: "Reports", icon: ClipboardList, module: "plan_reports" },
  { to: "/plans", label: "Production History", icon: History, module: "plans" },
  { to: "/data", label: "Excel Upload / Data Management", icon: Database, module: "uploads" },
  { to: "/settings", label: "Settings", icon: Settings, module: "settings", requireFull: true }
];

const DAILY_NAV: NavItem[] = [
  { to: "/daily", label: "Daily Dashboard", icon: Activity, module: "daily" },
  { to: "/reports/new", label: "Create Daily Report", icon: FilePlus2, module: "daily_entry" },
  { to: "/import", label: "Daily Excel Import", icon: FileSpreadsheet, module: "daily_entry" },
  { to: "/analytics", label: "Daily Analytics", icon: BarChart3, module: "analytics" },
  { to: "/stock", label: "Stock Overview", icon: Warehouse, module: "stock" },
  { to: "/stock-reconciliation", label: "APM-SAP Reconciliation", icon: FileSpreadsheet, module: "stock_reconciliation" },
  { to: "/history", label: "Daily Report History", icon: History, module: "daily" }
];

function Item({ item, onNavigate }: { item: NavItem; onNavigate: () => void }) {
  return (
    <NavLink to={item.to} end={item.end} onClick={onNavigate} title={item.label} className={({ isActive }) => `pl-link ${isActive ? "active" : ""}`}>
      <item.icon size={18} /><span className="pl-label">{item.label}</span>
    </NavLink>
  );
}

export function Shell({
  children, role, permissions, setRole, onSignOut, userEmail
}: {
  children: ReactNode; role: Role; permissions?: UserPermissions | null; setRole: (r: Role) => void; onSignOut: () => void; userEmail: string | null;
}) {
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("wk-side-collapsed") === "1"; } catch { return false; } });
  const [mobile, setMobile] = useState(false);
  const { dirty, doc } = usePlan();
  const toggle = () => { const v = !collapsed; setCollapsed(v); try { localStorage.setItem("wk-side-collapsed", v ? "1" : "0"); } catch { /* ignore */ } };
  const close = () => setMobile(false);
  const isAllowed = (i: NavItem) => i.requireFull ? canFullModule(role, permissions, i.module) : canViewModule(role, permissions, i.module);
  const visiblePlanning = PLANNING_NAV.filter(isAllowed);
  const visibleDaily = DAILY_NAV.filter(isAllowed);
  const roleName = role === "admin" ? "Administrator" : role === "boss" ? "Boss / Management" : "User";
  const previewMode = !import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_ANON_KEY;
  return <div className="pl-shell">
    <aside className={`pl-side ${collapsed ? "collapsed" : ""} ${mobile ? "mobile-open" : ""}`}>
      <div className="pl-brand">
        <div className="pl-brand-ico"><Factory size={21} /></div>
        <div><b>WARP KNITTING</b><small>PLANNING &amp; REPORTING</small></div>
        <button className="pl-collapse" onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>{collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}</button>
      </div>
      <nav className="pl-nav">
        {visiblePlanning.length > 0 && <><div className="pl-group-title">PLANNING</div>{visiblePlanning.map(i => <Item key={i.to} item={i} onNavigate={close} />)}</>}
        {visibleDaily.length > 0 && <><div className="pl-group-title">{visiblePlanning.length > 0 ? "DAILY REPORTS" : "YARN STOCK"}</div>{visibleDaily.map(i => <Item key={i.to} item={i} onNavigate={close} />)}</>}
      </nav>
      <div className="pl-user">
        <div className="pl-avatar">{(userEmail ?? roleName).slice(0, 1).toUpperCase()}</div>
        <div className="pl-user-text"><b>{userEmail ?? "Local preview"}</b><small>{roleName}</small></div>
        <button className="pl-signout" onClick={onSignOut} title="Sign out" aria-label="Sign out"><LogOut size={16} /></button>
      </div>
    </aside>
    <main className={`pl-main ${collapsed ? "collapsed" : ""}`}>
      <header className="pl-top">
        <button className="pl-burger" onClick={() => setMobile(v => !v)} aria-label="Menu"><Menu size={18} /></button>
        <div><h2>Warp Knitting Production Planning</h2><small>{doc ? `${doc.title || doc.planMonth} - ${doc.status}` : "No plan open"}</small></div>
        <div className="pl-top-right">
          {dirty && <span className="pl-pill amber">Unsaved changes</span>}
          {previewMode && <label style={{ fontSize: 12 }}>Preview role <select className="pl-select" value={role} onChange={e => setRole(e.target.value as Role)}><option value="admin">Admin</option><option value="boss">Boss</option><option value="user">User</option></select></label>}
          <span className="pl-pill grey"><ShieldCheck size={12} style={{ verticalAlign: -2 }} /> {roleName}</span>
        </div>
      </header>
      <NoticeToast />
      <div className="pl-content page-content">
        {previewMode && <div className="pl-notice warning"><b>Local preview mode:</b> Supabase is not configured, so everything is stored ONLY in this browser and other devices or logins cannot see it. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (README section 4) to store plans in the shared database.</div>}
        {children}
      </div>
      <footer className="pl-foot"><span>Developed By MD ASHIQ SHAHARIAR</span><span>Internal planning &amp; reporting application</span></footer>
    </main>
  </div>;
}

export function PageTitle({ title, subtitle, action }: { title: string; subtitle: string; action?: ReactNode }) {
  return <div className="page-title"><div><h1>{title}</h1><p>{subtitle}</p></div>{action}</div>;
}
export function StatCard({ label, value, unit, change, icon, tone = "blue" }: { label: string; value: string; unit?: string; change?: string; icon: ReactNode; tone?: string }) {
  return <div className="stat-card"><div className={`stat-icon ${tone}`}>{icon}</div><div className="stat-label">{label}</div><div className="stat-value">{value}<small>{unit}</small></div>{change && <div className="stat-change">{change}</div>}</div>;
}
