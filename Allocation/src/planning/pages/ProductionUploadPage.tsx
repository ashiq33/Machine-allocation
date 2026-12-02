import { useMemo, useState } from "react";
import { Download, CheckCircle2 } from "lucide-react";
import { usePlan } from "../PlanContext";
import { CountPills, FileDrop, Kpi, PlanGate, PlanHeader, Title, n0 } from "../ui";
import { usePersistentState } from "../usePersistent";
import { hashValue } from "../../lib/planning/hash";
import { parseProductionQtyFile } from "../../lib/planning/parse";
import type { ProdFileRow } from "../../lib/planning/parse";
import type { PlanDoc, Computed } from "../../lib/planning/plan";
import { findDuplicateProductionBatch, previewProduction } from "../../lib/planning/uploads";
import type { ProdStatus, ProductionMode } from "../../lib/planning/uploads";
import { downloadText } from "../../lib/planning/export";
import { todayIso } from "../../lib/planning/dates";

const LABEL: Record<ProdStatus, [string, "green" | "amber" | "red" | "grey" | "blue" | "violet"]> = {
  apply: ["will apply", "green"], flagged_over: ["over order qty - review", "amber"], mode_conflict: ["other mode used before", "amber"], unmatched_po: ["unmatched PO", "red"],
  invalid_qty: ["invalid quantity", "red"], duplicate: ["duplicate", "violet"], invalid_row: ["invalid row", "red"]
};

interface Parsed { fileName: string; rows: ProdFileRow[]; issues: Array<{ severity: string; message: string }>; hash: string }

export default function ProductionUploadPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function Inner({ doc, comp }: { doc: PlanDoc; comp: Computed }) {
  const { canChangeMachines, applyProduction, busy, setNotice } = usePlan();
  const [mode, setMode] = usePersistentState<ProductionMode | "">("wk-ui:produp:mode", "");
  const [date, setDate] = usePersistentState("wk-ui:produp:date", todayIso());
  const [sumDup, setSumDup] = usePersistentState("wk-ui:produp:sumDup", false);
  const [inclFlag, setInclFlag] = usePersistentState("wk-ui:produp:inclFlag", false);
  const [allowSwitch, setAllowSwitch] = usePersistentState("wk-ui:produp:allowSwitch", false);
  const [filter, setFilter] = usePersistentState("wk-ui:produp:filter", "all");
  const [parsed, setParsed] = usePersistentState<Parsed | null>("wk-ui:produp:parsed", null, false);
  const [result, setResult] = usePersistentState("wk-ui:produp:result", "", false);
  const [reading, setReading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const onFile = async (f: File) => {
    if (mode === "") { setNotice({ kind: "warning", text: "Choose the upload mode first: Cumulative or Daily." }); return; }
    setReading(true); setResult("");
    try {
      const p = await parseProductionQtyFile(f);
      const hash = await hashValue(p.rows.map(r => [r.po, String(r.qty)]));
      setParsed({ fileName: f.name, rows: p.rows, issues: p.issues, hash });
    } catch (e) { setNotice({ kind: "error", text: `Could not read the file: ${e instanceof Error ? e.message : String(e)}` }); }
    finally { setReading(false); }
  };

  const preview = useMemo(() => (parsed && mode !== "" ? previewProduction(doc, comp, parsed.rows, { mode, sumDuplicates: sumDup, includeFlagged: inclFlag, allowModeSwitch: allowSwitch }) : null), [doc, comp, parsed, mode, sumDup, inclFlag, allowSwitch]);
  const dupBatch = parsed && mode !== "" ? findDuplicateProductionBatch(doc, parsed.hash, mode, date) : null;
  const errors = parsed ? parsed.issues.filter(i => i.severity === "error") : [];
  const c = preview ? preview.counts : null;
  const shown = preview ? preview.items.filter(i => filter === "all" || i.status === filter) : [];
  const batches = (doc.batches ?? []).filter(b => b.kind === "production_qty").slice().reverse();
  const flaggedNow = (doc.productionRecords ?? []).filter(r => r.flagged).length;

  const apply = async () => {
    if (!preview || !parsed || mode === "") return;
    if (dupBatch) { setNotice({ kind: "error", text: `This exact file was already processed for ${date} (${dupBatch.mode}) on ${new Date(dupBatch.createdAt).toLocaleString()}. It cannot be processed twice.` }); return; }
    const applied = preview.counts.apply;
    const ok = await applyProduction(preview.items, { mode, date, fileName: parsed.fileName, fileHash: parsed.hash, totalRows: preview.total });
    if (ok) {
      setResult(`${preview.total} records uploaded (${mode}). ${applied} saved. ${preview.counts.unmatched_po} unmatched PO(s). ${preview.counts.invalid_qty + preview.counts.invalid_row} invalid. ${preview.counts.flagged_over} held for review (over order quantity). ${preview.counts.duplicate} duplicate. ${preview.counts.mode_conflict} held (other mode).`);
      setParsed(null);
    }
  };
  const report = () => {
    if (!preview) return;
    downloadText(["Row,PO,Qty,Result,Produced before,Produced after,Order qty,Detail", ...preview.items.map(i => [i.rowNo, i.po, `"${i.qtyText}"`, LABEL[i.status][0], Math.round(i.before), Math.round(i.after), i.orderQty ?? "", `"${(i.message + " " + i.warning).replace(/"/g, '""')}"`].join(","))].join("\n"), "production_upload_report.csv");
  };

  return <>
    <Title title="Production Upload" subtitle="Upload the ACTUAL produced quantities against existing orders (columns PO and Production Qty). The Produced, Remaining and Progress columns, the Gantt chart and the dashboard update at once. Use Order Upload to bring in new orders." />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Orders in plan" value={n0(comp.final.orders.length)} /><Kpi label="Total produced (m)" value={n0(comp.final.totals.totalConfirmedQty)} tone="good" />
      <Kpi label="Total remaining (m)" value={n0(comp.final.totals.totalRemainingQty)} /><Kpi label="Production uploads" value={String(batches.length)} /><Kpi label="Records held for review" value={String(flaggedNow)} tone={flaggedNow ? "warn" : undefined} sub="above order quantity" />
    </div>
    {!canChangeMachines && <div className="pl-notice error">Your account cannot change this plan, so it cannot upload production.</div>}

    <div className="pl-card" style={{ marginBottom: 16 }}>
      <h3>1. Choose the upload mode</h3>
      <p className="pl-sub-t">The two methods are never mixed: the mode is stored with every record.</p>
      <div className="pl-grid pl-g2" style={{ gap: 12 }}>
        <label className="pl-card" style={{ cursor: "pointer", borderColor: mode === "cumulative" ? "#14b8a6" : undefined, background: mode === "cumulative" ? "#f0fdfa" : undefined }}>
          <input type="radio" name="pmode" checked={mode === "cumulative"} onChange={() => setMode("cumulative")} /> <b>Cumulative upload</b>
          <div style={{ fontSize: 12.5, color: "#5d6d68", marginTop: 4 }}>The file holds the TOTAL produced so far. The uploaded total <b>replaces</b> the current produced total (uploading the same totals again changes nothing).</div>
        </label>
        <label className="pl-card" style={{ cursor: "pointer", borderColor: mode === "daily" ? "#14b8a6" : undefined, background: mode === "daily" ? "#f0fdfa" : undefined }}>
          <input type="radio" name="pmode" checked={mode === "daily"} onChange={() => setMode("daily")} /> <b>Daily production upload</b>
          <div style={{ fontSize: 12.5, color: "#5d6d68", marginTop: 4 }}>The file holds the quantity produced on ONE day. It is <b>added</b> to the current produced total. The same file cannot be processed twice for the same day.</div>
        </label>
      </div>
      <div className="pl-toolbar" style={{ marginTop: 12 }}>
        <div><label className="pl-label-f">{mode === "cumulative" ? "Totals as of (date)" : "Production date"}</label><input className="pl-input" type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
        {mode === "daily" && <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={sumDup} onChange={e => setSumDup(e.target.checked)} /> Sum duplicate PO rows</label>}
        <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={inclFlag} onChange={e => setInclFlag(e.target.checked)} /> Include rows above the order quantity</label>
        <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={allowSwitch} onChange={e => setAllowSwitch(e.target.checked)} /> Allow switching mode for POs that used the other mode</label>
      </div>
    </div>

    <div className="pl-card">
      <h3>2. Upload the Excel file</h3>
      <FileDrop title={mode === "" ? "Choose a mode above, then drop the Excel here" : "Drop the production Excel here, or click to browse"} hint="PO | Production Qty" busy={reading} onFile={f => void onFile(f)} fileName={parsed?.fileName} />
      {result && <div className="pl-notice success" style={{ marginTop: 12 }}><CheckCircle2 size={16} />{result}</div>}
      {parsed && errors.map((e, i) => <div key={i} className="pl-notice error" style={{ marginTop: 10 }}>{e.message}</div>)}
      {dupBatch && <div className="pl-notice error" style={{ marginTop: 10 }}>This exact file was already processed for {date} ({dupBatch.mode}) on {new Date(dupBatch.createdAt).toLocaleString()}. Change the date or the file - it will not be processed twice.</div>}
      {preview && c && errors.length === 0 && <>
        <div className="pl-kpis" style={{ marginTop: 14 }}>
          <Kpi label="Records uploaded" value={String(preview.total)} /><Kpi label="Will be saved" value={String(c.apply)} tone="good" />
          <Kpi label="Unmatched POs" value={String(c.unmatched_po)} tone={c.unmatched_po ? "bad" : "good"} /><Kpi label="Invalid quantities" value={String(c.invalid_qty + c.invalid_row)} tone={c.invalid_qty + c.invalid_row ? "bad" : "good"} />
          <Kpi label="Held for review" value={String(c.flagged_over + c.mode_conflict)} tone={c.flagged_over + c.mode_conflict ? "warn" : "good"} sub="over order qty / other mode" /><Kpi label="Duplicates" value={String(c.duplicate)} tone={c.duplicate ? "warn" : "good"} />
        </div>
        <div className="pl-toolbar">
          <select className="pl-select" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All records</option>{(Object.keys(LABEL) as ProdStatus[]).filter(k => c[k] > 0).map(k => <option key={k} value={k}>{LABEL[k][0]} ({c[k]})</option>)}</select>
          <span className="grow" /><button className="pl-btn small" onClick={report}><Download size={14} />Preview report (CSV)</button>
        </div>
        <div className="pl-tablewrap" style={{ maxHeight: 380 }}><table className="pl-table">
          <thead><tr><th>Row</th><th>PO</th><th className="num">Uploaded</th><th className="num">Order qty</th><th className="num">Produced now</th><th className="num">Produced after</th><th>Result</th><th>Detail</th></tr></thead>
          <tbody>{shown.slice(0, 500).map(i => <tr key={i.rowNo}><td>{i.rowNo}</td><td><b>{i.po}</b></td><td className="num">{i.qty !== null ? n0(i.qty) : i.qtyText}</td><td className="num">{i.orderQty !== null ? n0(i.orderQty) : "-"}</td>
            <td className="num">{n0(i.before)}</td><td className="num"><b>{i.status === "apply" || i.status === "flagged_over" || i.status === "mode_conflict" ? n0(i.after) : "-"}</b></td>
            <td><span className={`pl-pill ${LABEL[i.status][1]}`}>{LABEL[i.status][0]}</span></td><td style={{ fontSize: 12 }}>{i.message} {i.warning && <span style={{ color: "#b45309" }}>{i.warning}</span>}</td></tr>)}</tbody></table></div>
        <div className="pl-toolbar" style={{ marginTop: 12 }}>
          <button className="pl-btn primary" disabled={busy || !canChangeMachines || c.apply === 0 || dupBatch !== null} onClick={() => void apply()}><CheckCircle2 size={16} />{busy ? "Saving..." : `Save ${c.apply} production record(s)`}</button>
          <button className="pl-btn" onClick={() => setParsed(null)}>Cancel</button>
          <CountPills items={[["saved", c.apply, "green"], ["unmatched", c.unmatched_po, "red"], ["held", c.flagged_over + c.mode_conflict, "amber"], ["invalid", c.invalid_qty + c.invalid_row, "red"]]} />
        </div>
        {busy && <div className="pl-meter"><i style={{ width: "100%", animation: "pl-pulse 1.1s ease-in-out infinite" }} /></div>}
      </>}
    </div>

    <div className="pl-card" style={{ marginTop: 16 }}>
      <h3>Upload history</h3><p className="pl-sub-t">Every production upload is kept. Click a row to see the records it created.</p>
      <div className="pl-tablewrap" style={{ maxHeight: 320 }}><table className="pl-table">
        <thead><tr><th>Uploaded</th><th>File</th><th>Mode</th><th>Date</th><th className="num">Rows</th><th className="num">Saved</th><th className="num">Skipped</th></tr></thead>
        <tbody>{batches.map(b => <tr key={b.id} style={{ cursor: "pointer" }} onClick={() => setOpen(open === b.id ? null : b.id)} className={open === b.id ? "manual" : ""}>
          <td style={{ whiteSpace: "nowrap" }}>{new Date(b.createdAt).toLocaleString()}</td><td>{b.fileName}</td><td><span className={`pl-pill ${b.mode === "daily" ? "blue" : "violet"}`}>{b.mode}</span></td><td>{b.productionDate}</td>
          <td className="num">{b.rowsTotal}</td><td className="num"><b>{b.rowsApplied}</b></td><td className="num">{b.rowsSkipped}</td></tr>)}
          {batches.length === 0 && <tr><td colSpan={7} style={{ textAlign: "center", padding: 18, color: "#78857f" }}>No production upload yet.</td></tr>}</tbody></table></div>
      {open && <div className="pl-tablewrap" style={{ maxHeight: 280, marginTop: 10 }}><table className="pl-table">
        <thead><tr><th>PO</th><th className="num">Uploaded qty</th><th className="num">Produced before</th><th className="num">Produced after</th><th>Review</th></tr></thead>
        <tbody>{(doc.productionRecords ?? []).filter(r => r.batchId === open).map(r => <tr key={r.id}><td><b>{r.poNumber}</b></td><td className="num">{n0(r.qty)}</td><td className="num">{n0(r.producedBefore)}</td><td className="num">{n0(r.producedAfter)}</td><td>{r.flagged ? <span className="pl-pill amber">over order qty</span> : ""}</td></tr>)}</tbody></table></div>}
    </div>
  </>;
}
