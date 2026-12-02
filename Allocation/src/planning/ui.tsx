import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Copy, FileSpreadsheet, Info, RefreshCw, RotateCcw, Save, Undo2, UploadCloud, X, XCircle } from "lucide-react";
import { usePlan } from "./PlanContext";
import type { MachineDef, OrderResult } from "../lib/planning/types";
import type { PlanDoc } from "../lib/planning/plan";
import { checkMachineChange } from "../lib/planning/plan";

export const n0 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : Math.round(v).toLocaleString("en-US"));
export const n1 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
export const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : `${(v * 100).toFixed(d)}%`);
export const dshort = (iso: string | null | undefined) => {
  if (!iso) return "-";
  const d = new Date(iso.slice(0, 10) + "T00:00:00Z");
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
};
export const monthLabel = (iso: string) => new Date(iso.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

export function Title({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return <div className="pl-title"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action && <div className="pl-toolbar" style={{ margin: 0 }}>{action}</div>}</div>;
}

export function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" | "bad" | "good" }) {
  return <div className={`pl-kpi ${tone ?? ""}`}><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</div>;
}

export function StatusPill({ status }: { status: string }) {
  const cls = status === "Completed" || status === "COMPLETED" ? "green" : status === "In progress" ? "amber" : status === "UNALLOCATED" ? "red" : status === "Not started" ? "grey" : "blue";
  return <span className={`pl-pill ${cls}`}>{status || "-"}</span>;
}

export function GaugePill({ gauge }: { gauge: string }) {
  const cls = gauge === "28G" ? "blue" : gauge === "32G" ? "violet" : gauge === "22G" ? "amber" : "grey";
  return <span className={`pl-pill ${cls}`}>{gauge || "?"}</span>;
}

export function NoticeToast() {
  const { notice, setNotice } = usePlan();
  if (!notice) return null;
  const Icon = notice.kind === "error" ? XCircle : notice.kind === "warning" ? AlertTriangle : notice.kind === "success" ? CheckCircle2 : Info;
  return <div className={`pl-notice pl-toast ${notice.kind}`} role="alert"><Icon size={18} style={{ flex: "none", marginTop: 1 }} /><div style={{ flex: 1 }}>{notice.text}</div><button className="pl-btn small" style={{ padding: 2 }} onClick={() => setNotice(null)} aria-label="Dismiss"><X size={14} /></button></div>;
}

/** Shown by every page that needs a plan. */
export function PlanGate({ children }: { children: (doc: PlanDoc, comp: NonNullable<ReturnType<typeof usePlan>["comp"]>) => ReactNode }) {
  const { doc, comp, loading } = usePlan();
  if (loading) return <div className="pl-empty"><h3>Loading plans...</h3></div>;
  if (!doc || !comp) {
    return <div className="pl-card pl-empty"><h3>No production plan yet</h3><p>Upload the monthly orders Excel file (Order Upload) and press CONFIRM to create the first allocation.</p><Link className="pl-btn primary" to="/upload">Go to Order Upload</Link></div>;
  }
  return <>{children(doc, comp)}</>;
}

export function PlanHeader() {
  const { doc } = usePlan();
  if (!doc) return null;
  return <div className="pl-toolbar" style={{ marginBottom: 10 }}>
    <span className="pl-pill blue">{monthLabel(doc.planMonth)}</span>
    <span className={`pl-pill ${doc.status === "confirmed" ? "green" : "amber"}`}>{doc.status}</span>
    <span className="pl-pill grey">{doc.version > 0 ? `version ${doc.version}` : "new version (number assigned on save)"}</span>
  </div>;
}

/** Save / Undo / Reset / Recalculate / Confirm / New version bar used on the planning pages. */
export function ChangeBar() {
  const { doc, dirty, busy, canUndo, undo, resetAuto, recalc, save, confirm, saveAsNewVersion, reloadPlan, canChangeMachines, canConfirm, canUpload, editBlockedReason, autoSave, setAutoSave } = usePlan();
  if (!doc) return null;
  const saved = doc.id !== "";
  return <div className="pl-toolbar">
    <button className="pl-btn primary" disabled={!dirty || busy} onClick={() => void save()}><Save size={15} />{busy ? "Saving..." : "Save changes"}</button>
    {saved && doc.status === "draft" && canConfirm && <button className="pl-btn" disabled={busy} onClick={() => void confirm()}><CheckCircle2 size={15} />Confirm plan</button>}
    <button className="pl-btn" disabled={!canUndo || !canChangeMachines} onClick={undo}><Undo2 size={15} />Undo last change</button>
    <button className="pl-btn" disabled={!canChangeMachines} onClick={() => { if (window.confirm("Remove ALL manual changes and return to the automatic allocation?")) resetAuto(); }}><RotateCcw size={15} />Reset to automatic</button>
    <button className="pl-btn" onClick={recalc}><RefreshCw size={15} />Recalculate allocation</button>
    {saved && canUpload && <button className="pl-btn" disabled={busy} title="Keeps this version unchanged and saves your current state as the next version of the month" onClick={() => { if (window.confirm(`Save the current state as a NEW version of ${monthLabel(doc.planMonth)}? Version ${doc.version} stays as it is.`)) void saveAsNewVersion(); }}><Copy size={15} />Save as new version</button>}
    {saved && <button className="pl-btn" disabled={busy} onClick={() => void reloadPlan()} title="Reload this plan from the database"><RefreshCw size={15} />Reload from database</button>}
    <label style={{ fontSize: 12.5 }} title="Writes your changes to the database a moment after you make them"><input type="checkbox" checked={autoSave} onChange={e => setAutoSave(e.target.checked)} /> Auto-save</label>
    {dirty && busy && <span className="pl-pill blue">Saving...</span>}
    {dirty && !busy && <span className="pl-pill amber">{autoSave && saved ? "Auto-save in a moment..." : "Unsaved changes"}</span>}
    {!dirty && saved && <span className="pl-pill green">Saved in database (v{doc.version})</span>}
    {!saved && <span className="pl-pill amber">Not saved yet</span>}
    {!canChangeMachines && <span className="pl-pill red">{editBlockedReason}</span>}
  </div>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <div className="pl-modal-bg" onClick={onClose}><div className="pl-modal" onClick={e => e.stopPropagation()}>
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}><h3 style={{ margin: 0, color: "#0F3D3E", fontSize: 17 }}>{title}</h3><button className="pl-btn small" onClick={onClose} aria-label="Close"><X size={14} /></button></div>
    {children}
  </div></div>;
}

/** Machine dropdown. Incompatible machines are listed but clearly marked, and choosing one shows a warning instead of changing anything. */
export function MachineSelect({ doc, order, onPick, disabled }: { doc: PlanDoc; order: OrderResult; onPick: (machineNo: number | null) => void; disabled?: boolean }) {
  const groups: Record<string, MachineDef[]> = {};
  doc.machines.filter(m => m.active).forEach(m => { (groups[m.gauge] = groups[m.gauge] ?? []).push(m); });
  const current = order.state === "ALLOCATED" && order.machineNo !== null ? String(order.machineNo) : "";
  const keys = Object.keys(groups).sort();
  return <select className="pl-select" style={{ minWidth: 118 }} value={current} disabled={disabled || order.status === "Completed"}
    onChange={e => { const v = e.target.value; onPick(v === "" ? null : Number(v)); }}
    title={order.status === "Completed" ? "Completed orders are released from their machine" : "Change machine"}>
    <option value="">{order.state === "ALLOCATED" ? "Automatic" : order.state === "COMPLETED" ? "Completed" : "Unallocated"}</option>
    {keys.map(g => <optgroup key={g} label={`${g} machines${g === order.gauge ? " (compatible)" : " (incompatible)"}`}>
      {groups[g].map(m => <option key={m.machineNo} value={m.machineNo}>{m.machineNo} - {m.group}{checkMachineChange(doc, order, m.machineNo).ok ? "" : " x"}</option>)}
    </optgroup>)}
  </select>;
}

export function Meter({ value, tone }: { value: number; tone?: "warn" | "bad" | "idle" }) {
  const w = Math.max(0, Math.min(1, value)) * 100;
  return <div className={`pl-meter ${tone ?? ""}`}><i style={{ width: `${w}%` }} /></div>;
}

export function loadTone(flag: string): "warn" | "bad" | "idle" | undefined {
  return flag === "OVERLOAD" ? "bad" : flag === "NEAR LIMIT" ? "warn" : flag.startsWith("IDLE") ? "idle" : undefined;
}

export function FlagPill({ flag }: { flag: string }) {
  const cls = flag === "OVERLOAD" ? "red" : flag === "NEAR LIMIT" ? "amber" : flag === "OK" ? "green" : "grey";
  return <span className={`pl-pill ${cls}`}>{flag}</span>;
}



/** Drag-and-drop / click-to-browse Excel upload area with a progress indicator. */
export function FileDrop({ title, hint, busy, onFile, fileName }: { title: string; hint?: string; busy?: boolean; onFile: (f: File) => void; fileName?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return <div>
    <div className={`pl-drop ${over ? "over" : ""}`} style={{ padding: 18 }} onClick={() => ref.current?.click()}
      onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f); }}>
      <UploadCloud size={28} />
      <div style={{ fontWeight: 700, color: "#0F3D3E", margin: "6px 0 2px" }}>{busy ? "Reading the Excel file..." : title}</div>
      {hint && <div style={{ fontSize: 12.5 }}>{hint}</div>}
      {fileName && !busy && <div style={{ fontSize: 12.5, marginTop: 6 }}><FileSpreadsheet size={13} style={{ verticalAlign: -2 }} /> {fileName}</div>}
      <input ref={ref} type="file" accept=".xlsx,.xlsm,.xls" hidden onChange={e => { const f = e.target.files && e.target.files[0]; if (f) onFile(f); if (ref.current) ref.current.value = ""; }} />
    </div>
    {busy && <div className="pl-meter" style={{ marginTop: 8 }}><i style={{ width: "100%", animation: "pl-pulse 1.1s ease-in-out infinite" }} /></div>}
  </div>;
}

export function CountPills({ items }: { items: Array<[string, number, "green" | "amber" | "red" | "grey" | "blue" | "violet"]> }) {
  return <div className="pl-toolbar" style={{ marginBottom: 8 }}>{items.filter(i => i[1] > 0).map(i => <span key={i[0]} className={`pl-pill ${i[2]}`}>{i[1]} {i[0]}</span>)}</div>;
}
