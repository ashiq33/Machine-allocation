import { useState } from "react";
import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import {
  Activity, BarChart3, CalendarRange, ChevronsLeft, ChevronsRight, ClipboardList, Cpu, Database, Factory, FilePlus2, FileSpreadsheet, History,
  LayoutDashboard, ListChecks, LogOut, Menu, Settings, ShieldCheck, Upload, Warehouse
} from "lucide-react";
import type { Role } from "./types";
import { NoticeToast } from "./planning/ui";
import { usePlan } from "./planning/PlanContext";

type IconType = (props: { size?: number }) => ReactNode;
interface NavItem { to: string; label: string; icon: IconType; roles: Role[]; end?: boolean; sub?: NavItem[] }

const ALL: Role[] = ["admin", "boss", "user"];

// Role-based menu. admin = everything, boss = view + edit allocation + reports, user = upload / process / change machines.
const PLANNING_NAV: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, roles: ALL, end: true },
  { to: "/planning", label: "Production Planning", icon: CalendarRange, roles: ALL, end: true },
  { to: "/orders", label: "Order Management", icon: FileSpreadsheet, roles: ALL },
  { to: "/upload", label: "Order Upload", icon: Upload, roles: ["admin", "user"] },
  { to: "/production-upload", label: "Production Upload", icon: FilePlus2, roles: ["admin", "user"] },
  { to: "/planning/gantt", label: "Gantt Chart", icon: BarChart3, roles: ALL },
  { to: "/machines", label: "Machine Allocation", icon: Cpu, roles: ALL },
  { to: "/allocation", label: "Allocation Results", icon: ListChecks, roles: ALL },
  { to: "/plan-reports", label: "Reports", icon: ClipboardList, roles: ["admin", "boss"] },
  { to: "/plans", label: "Production History", icon: History, roles: ALL },
  { to: "/data", label: "Excel Upload / Data Management", icon: Database, roles: ["admin", "user"] },
  { to: "/settings", label: "Settings", icon: Settings, roles: ["admin"] }
];

const DAILY_NAV: NavItem[] = [
  { to: "/daily", label: "Daily Dashboard", icon: Activity, roles: ["admin", "boss"] },
  { to: "/reports/new", label: "Create Daily Report", icon: FilePlus2, roles: ["admin"] },
  { to: "/import", label: "Daily Excel Import", icon: FileSpreadsheet, roles: ["admin"] },
  { to: "/analytics", label: "Daily Analytics", icon: BarChart3, roles: ["admin", "boss"] },
  { to: "/stock", label: "Stock Overview", icon: Warehouse, roles: ["admin", "boss"] },
  { to: "/stock-reconciliation", label: "APM-SAP Reconciliation", icon: FileSpreadsheet, roles: ALL },
  { to: "/history", label: "Daily Report History", icon: History, roles: ["admin", "boss"] }
];

function Item({ item, role, onNavigate }: { item: NavItem; role: Role; onNavigate: () => void }) {
  if (!item.roles.includes(role)) return null;
  return <>
    <NavLink to={item.to} end={item.end ?? Boolean(item.sub)} onClick={onNavigate} title={item.label} className={({ isActive }) => `pl-link ${isActive ? "active" : ""}`}>
      <item.icon size={18} /><span className="pl-label">{item.label}</span>
    </NavLink>
    {item.sub && <div className="pl-sub">{item.sub.map(s => <Item key={s.to} item={s} role={role} onNavigate={onNavigate} />)}</div>}
  </>;
}

export function Shell({ children, role, setRole, onSignOut, userEmail }: { children: ReactNode; role: Role; setRole: (r: Role) => void; onSignOut: () => void; userEmail: string | null }) {
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("wk-side-collapsed") === "1"; } catch { return false; } });
  const [mobile, setMobile] = useState(false);
  const { dirty, doc } = usePlan();
  const toggle = () => { const v = !collapsed; setCollapsed(v); try { localStorage.setItem("wk-side-collapsed", v ? "1" : "0"); } catch { /* ignore */ } };
  const close = () => setMobile(false);
  const roleName = role === "admin" ? "Administrator" : role === "boss" ? "Boss / Management" : "User";
  const previewMode = !import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_ANON_KEY;
  const showDaily = role !== "user";
  return <div className="pl-shell">
    <aside className={`pl-side ${collapsed ? "collapsed" : ""} ${mobile ? "mobile-open" : ""}`}>
      <div className="pl-brand">
        <div className="pl-brand-ico"><Factory size={21} /></div>
        <div><b>WARP KNITTING</b><small>PLANNING &amp; REPORTING</small></div>
        <button className="pl-collapse" onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>{collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}</button>
      </div>
      <nav className="pl-nav">
        <div className="pl-group-title">PLANNING</div>
        {PLANNING_NAV.map(i => <Item key={i.to} item={i} role={role} onNavigate={close} />)}
        {showDaily && <><div className="pl-group-title">DAILY REPORTS</div>{DAILY_NAV.map(i => <Item key={i.to} item={i} role={role} onNavigate={close} />)}</>}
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
