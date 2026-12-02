import { useEffect, useState } from "react";
import { usePlan } from "../PlanContext";
import { Kpi, Meter, Title, dshort, monthLabel, n0, pct } from "../ui";
import type { HistoryEntry } from "../../lib/planning/plan";
import type { Snapshot } from "../../lib/planning/db";
import { listHistory, listPoKoBatches, listSnapshots } from "../../lib/planning/db";
import type { UploadBatch } from "../../lib/planning/plan";

type Tab = "plans" | "audit" | "schedules" | "uploads" | "batches";

export default function HistoryPage() {
  const { plans, doc, openPlan, busy, refreshPlans, comp, setNotice } = usePlan();
  const [tab, setTab] = useState<Tab>("plans");
  const [audit, setAudit] = useState<Array<HistoryEntry & { email: string }>>([]);
  const [snaps, setSnaps] = useState<Snapshot[]>([]);
  const [snapId, setSnapId] = useState("");
  const [koBatches, setKoBatches] = useState<UploadBatch[]>([]);
  useEffect(() => { if (tab === "batches") void listPoKoBatches().then(setKoBatches).catch(() => { /* optional */ }); }, [tab]);

  useEffect(() => { void refreshPlans(false); }, [refreshPlans]);
  useEffect(() => {
    if (!doc || doc.id === "") { setAudit([]); setSnaps([]); return; }
    let alive = true;
    void listHistory(doc.id).then(a => { if (alive) setAudit(a); }).catch(e => setNotice({ kind: "error", text: String(e instanceof Error ? e.message : e) }));
    void listSnapshots(doc.id).then(s => { if (alive) { setSnaps(s); if (s.length) setSnapId(s[0].id); } }).catch(() => { /* optional */ });
    return () => { alive = false; };
  }, [doc?.id, doc?.updatedAt, setNotice]);

  const snap = snaps.find(s => s.id === snapId) ?? null;
  const cur = new Map<string, number | null>();
  comp?.final.orders.forEach(r => cur.set(r.poNumber, r.state === "ALLOCATED" ? r.machineNo : null));

  return <>
    <Title title="Production History" subtitle="Every confirmed monthly plan is kept. Open an earlier month, review the original uploads, the automatic allocation, every manual machine change and planned versus actual production." />
    <div className="pl-tabs">
      {([["plans", "Monthly plans"], ["audit", "Machine change audit"], ["schedules", "Saved schedules"], ["uploads", "Original uploads"], ["batches", "Machine / production / KO uploads"]] as Array<[Tab, string]>).map(([k, l]) => <button key={k} className={`pl-tab ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>{l}</button>)}
    </div>

    {tab === "plans" && <div className="pl-tablewrap"><table className="pl-table">
      <thead><tr><th>Month</th><th>Plan</th><th>Version</th><th>Status</th><th className="num">POs</th><th className="num">Order qty (m)</th><th className="num">Planned (m)</th><th className="num">Actual (m)</th><th className="num">Remaining (m)</th><th>Completion</th><th className="num">Util.</th><th>Updated</th><th></th></tr></thead>
      <tbody>
        {plans.map(p => {
          const s = p.summary; const comp2 = s.totalOrderQty ? (s.totalConfirmedQty ?? 0) / s.totalOrderQty : 0;
          return <tr key={p.id} className={doc?.id === p.id ? "manual" : ""}>
            <td><b>{monthLabel(p.planMonth)}</b></td><td>{p.title}</td><td>v{p.version}</td><td><span className={`pl-pill ${p.status === "confirmed" ? "green" : "amber"}`}>{p.status}</span></td>
            <td className="num">{n0(s.poCount)}</td><td className="num">{n0(s.totalOrderQty)}</td><td className="num">{n0(s.totalAllocatedQty)}</td><td className="num">{n0(s.totalConfirmedQty)}</td><td className="num">{n0(s.totalRemainingQty)}</td>
            <td style={{ minWidth: 120 }}><div style={{ display: "flex", gap: 6, alignItems: "center" }}><div style={{ flex: 1 }}><Meter value={comp2} /></div>{pct(comp2, 0)}</div></td>
            <td className="num">{s.utilization !== undefined ? pct(s.utilization) : "-"}</td><td style={{ whiteSpace: "nowrap" }}>{dshort(p.updatedAt)}</td>
            <td><button className="pl-btn small" disabled={busy || doc?.id === p.id} onClick={() => void openPlan(p.id)}>{doc?.id === p.id ? "Open" : "Open plan"}</button></td>
          </tr>;
        })}
        {plans.length === 0 && <tr><td colSpan={13} style={{ textAlign: "center", padding: 28, color: "#78857f" }}>No saved plans yet.</td></tr>}
      </tbody></table></div>}

    {tab !== "plans" && !doc && <div className="pl-card pl-empty"><h3>Open a plan first</h3><p>Choose a plan on the "Monthly plans" tab.</p></div>}

    {tab === "audit" && doc && <>
      <div className="pl-kpis"><Kpi label="Plan" value={monthLabel(doc.planMonth)} sub={`version ${doc.version}`} /><Kpi label="Logged changes" value={String(audit.length)} /><Kpi label="Manual machine orders now" value={String(doc.orders.filter(o => o.lockedMachine !== null).length)} /></div>
      <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>When</th><th>User</th><th>PO</th><th>Action</th><th>From</th><th>To</th><th>Detail</th></tr></thead>
        <tbody>{audit.map(a => <tr key={a.id}><td style={{ whiteSpace: "nowrap" }}>{new Date(a.at).toLocaleString()}</td><td>{a.email || a.by}</td><td>{a.poNumber}</td><td><span className="pl-pill blue">{a.action}</span></td><td>{a.fromMachine ?? "-"}</td><td>{a.toMachine ?? "-"}</td><td>{a.detail}</td></tr>)}
          {audit.length === 0 && <tr><td colSpan={7} style={{ textAlign: "center", padding: 24, color: "#78857f" }}>No saved changes for this plan yet. Changes are logged when you press Save changes.</td></tr>}</tbody></table></div></>}

    {tab === "schedules" && doc && <>
      <div className="pl-toolbar"><select className="pl-select" value={snapId} onChange={e => setSnapId(e.target.value)}>{snaps.map(s => <option key={s.id} value={s.id}>{new Date(s.savedAt).toLocaleString()} - {s.label}</option>)}</select><span style={{ fontSize: 12.5, color: "#6b7a75" }}>Compare a saved schedule with the plan as it is now.</span></div>
      {snap ? <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>PO</th><th>State then</th><th>Machine then</th><th>Automatic machine then</th><th>Dates then</th><th className="num">Remaining then (m)</th><th>Machine now</th><th>Changed?</th></tr></thead>
        <tbody>{snap.data.rows.map(r => { const now = cur.get(r.po) ?? null; const changed = now !== r.machine; return <tr key={r.po} className={changed ? "manual" : ""}><td>{r.po}</td><td>{r.state}</td><td>{r.machine ?? "-"}</td><td>{r.auto ?? "-"}</td><td>{dshort(r.start)} - {dshort(r.end)}</td><td className="num">{n0(r.remaining)}</td><td>{now ?? "-"}</td><td>{changed ? <span className="pl-pill amber">changed</span> : ""}</td></tr>; })}</tbody></table></div>
        : <div className="pl-card pl-empty"><p>No saved schedules for this plan yet. A snapshot is stored every time you save.</p></div>}</>}

    {tab === "batches" && doc && <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>When</th><th>Type</th><th>File</th><th>Mode / date</th><th className="num">Rows</th><th className="num">Applied</th><th className="num">Skipped</th></tr></thead>
      <tbody>{[...(doc.batches ?? []), ...koBatches].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map(b => <tr key={b.id}><td style={{ whiteSpace: "nowrap" }}>{new Date(b.createdAt).toLocaleString()}</td>
        <td><span className={`pl-pill ${b.kind === "production_qty" ? "green" : b.kind === "po_ko" ? "violet" : "blue"}`}>{b.kind === "production_qty" ? "production" : b.kind === "po_ko" ? "PO to KO" : "machine allocation"}</span></td><td>{b.fileName}</td>
        <td>{b.mode ? `${b.mode}${b.productionDate ? " - " + b.productionDate : ""}` : "-"}</td><td className="num">{b.rowsTotal}</td><td className="num"><b>{b.rowsApplied}</b></td><td className="num">{b.rowsSkipped}</td></tr>)}
        {(doc.batches ?? []).length + koBatches.length === 0 && <tr><td colSpan={7} style={{ textAlign: "center", padding: 24, color: "#78857f" }}>No machine allocation, production or PO to KO upload yet.</td></tr>}</tbody></table></div>}

    {tab === "uploads" && doc && <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>Uploaded</th><th>Type</th><th>File</th><th className="num">Rows</th></tr></thead>
      <tbody>{doc.uploads.map(u => <tr key={u.id}><td>{new Date(u.uploadedAt).toLocaleString()}</td><td><span className="pl-pill blue">{u.kind}</span></td><td>{u.fileName}</td><td className="num">{n0(u.rows)}</td></tr>)}
        {doc.uploads.length === 0 && <tr><td colSpan={4} style={{ textAlign: "center", padding: 24, color: "#78857f" }}>No uploads recorded for this plan.</td></tr>}</tbody></table>
      <p style={{ padding: "8px 12px", fontSize: 12, color: "#78857f" }}>The parsed rows of every upload are stored in Supabase (production_uploads.payload), so the original data of each month can be reviewed or re-exported.</p></div>}
  </>;
}
