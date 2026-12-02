import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Download } from "lucide-react";
import { usePlan } from "./PlanContext";
import { CountPills, FileDrop, Kpi, Meter } from "./ui";
import { usePersistentState } from "./usePersistent";
import type { PlanDoc, Computed, UploadBatch } from "../lib/planning/plan";
import { listPoKoBatches } from "../lib/planning/db";
import { hashValue } from "../lib/planning/hash";
import { parseAllocationFile, parsePoKoFile } from "../lib/planning/parse";
import type { AllocFileRow, KoFileRow, SimpleParse } from "../lib/planning/parse";
import { previewMachineAllocation, previewPoKo } from "../lib/planning/uploads";
import type { AllocStatus, KoStatus } from "../lib/planning/uploads";
import { downloadText } from "../lib/planning/export";

const ALLOC_LABEL: Record<AllocStatus, [string, "green" | "amber" | "red" | "grey" | "blue" | "violet"]> = {
  update: ["will update", "green"], unchanged: ["unchanged", "grey"], unmatched_po: ["unmatched PO", "red"], description_mismatch: ["description mismatch", "amber"],
  invalid_machine: ["invalid machine", "red"], duplicate: ["duplicate", "violet"], conflict: ["conflicting machines", "red"], completed: ["order completed", "grey"], invalid_row: ["invalid row", "red"]
};
const KO_LABEL: Record<KoStatus, [string, "green" | "amber" | "red" | "grey" | "blue" | "violet"]> = {
  new: ["new", "green"], updated: ["updated", "blue"], unchanged: ["unchanged", "grey"], duplicate: ["duplicate", "violet"], conflict: ["conflict", "red"], invalid_row: ["invalid row", "red"]
};

interface Parsed<T> { fileName: string; rows: T[]; issues: SimpleParse<T>["issues"]; hash: string; hasDescription: boolean }

export function BatchHistory({ batches, empty }: { batches: UploadBatch[]; empty: string }) {
  return <div className="pl-tablewrap" style={{ maxHeight: 280 }}><table className="pl-table">
    <thead><tr><th>When</th><th>File</th><th>Mode / date</th><th className="num">Rows</th><th className="num">Applied</th><th className="num">Skipped</th><th>By</th></tr></thead>
    <tbody>{batches.map(b => <tr key={b.id}><td style={{ whiteSpace: "nowrap" }}>{new Date(b.createdAt).toLocaleString()}</td><td>{b.fileName}</td><td>{b.mode ? `${b.mode}${b.productionDate ? " - " + b.productionDate : ""}` : "-"}</td>
      <td className="num">{b.rowsTotal}</td><td className="num"><b>{b.rowsApplied}</b></td><td className="num">{b.rowsSkipped}</td><td>{b.createdBy.slice(0, 8)}</td></tr>)}
      {batches.length === 0 && <tr><td colSpan={7} style={{ textAlign: "center", padding: 18, color: "#78857f" }}>{empty}</td></tr>}</tbody></table></div>;
}

// ------------------------------------------------------------------------------------------------
// Machine allocation upload (PO + Material Description + Machine No)
// ------------------------------------------------------------------------------------------------
export function AllocUploadPanel({ doc, comp }: { doc: PlanDoc; comp: Computed }) {
  const { canChangeMachines, applyAllocationUpload, busy, setNotice } = usePlan();
  const [parsed, setParsed] = usePersistentState<Parsed<AllocFileRow> | null>("wk-ui:allocup:parsed", null, false);
  const [ignoreDesc, setIgnoreDesc] = usePersistentState("wk-ui:allocup:ignoreDesc", false);
  const [filter, setFilter] = usePersistentState<string>("wk-ui:allocup:filter", "all");
  const [reading, setReading] = useState(false);
  const [result, setResult] = usePersistentState<string>("wk-ui:allocup:result", "", false);

  const onFile = async (f: File) => {
    setReading(true); setResult("");
    try {
      const p = await parseAllocationFile(f);
      const hash = await hashValue(p.rows.map(r => [r.po, r.description, r.machine]));
      setParsed({ fileName: f.name, rows: p.rows, issues: p.issues, hash, hasDescription: p.hasDescription });
      if (!p.hasDescription) setIgnoreDesc(true);
    } catch (e) { setNotice({ kind: "error", text: `Could not read the file: ${e instanceof Error ? e.message : String(e)}` }); }
    finally { setReading(false); }
  };

  const preview = useMemo(() => (parsed ? previewMachineAllocation(doc, comp, parsed.rows, { ignoreDescription: ignoreDesc || !parsed.hasDescription }) : null), [doc, comp, parsed, ignoreDesc]);
  const errors = parsed ? parsed.issues.filter(i => i.severity === "error") : [];
  const c = preview ? preview.counts : null;
  const shown = preview ? preview.items.filter(i => filter === "all" || i.status === filter) : [];
  const batches = (doc.batches ?? []).filter(b => b.kind === "machine_alloc").slice().reverse();

  const apply = async () => {
    if (!preview || !parsed) return;
    const total = preview.total;
    const updated = preview.counts.update;
    const ok = await applyAllocationUpload(preview.items, { fileName: parsed.fileName, fileHash: parsed.hash });
    if (ok) {
      setResult(`${total} records uploaded. ${updated} successfully updated. ${preview.counts.unmatched_po} unmatched PO(s). ${preview.counts.description_mismatch} description mismatch(es). ${preview.counts.invalid_machine} invalid machine assignment(s). ${preview.counts.duplicate + preview.counts.conflict} duplicate/conflicting record(s). ${preview.counts.unchanged} unchanged.`);
      setParsed(null);
    }
  };
  const report = () => {
    if (!preview) return;
    downloadText(["Row,PO,Material Description,Machine No,Result,Detail", ...preview.items.map(i => [i.rowNo, i.po, `"${i.description.replace(/"/g, '""')}"`, i.machine, ALLOC_LABEL[i.status][0], `"${i.message.replace(/"/g, '""')}"`].join(","))].join("\n"), "machine_allocation_upload_report.csv");
  };

  return <div>
    <p className="pl-sub-t">Upload an Excel file with the columns <b>PO</b>, <b>Material Description</b> and <b>Machine No</b>. Existing orders are matched by PO <i>and</i> description; only the machine is changed (orders are never created, quantities are never touched). The change is the same as choosing the machine in the Action column.</p>
    {!canChangeMachines && <div className="pl-notice error">Your account cannot change machine assignments of this plan.</div>}
    <FileDrop title="Drop the machine allocation Excel here, or click to browse" hint="PO | Material Description | Machine No" busy={reading} onFile={f => void onFile(f)} fileName={parsed?.fileName} />
    {result && <div className="pl-notice success" style={{ marginTop: 12 }}><CheckCircle2 size={16} />{result}</div>}
    {parsed && errors.map((e, i) => <div key={i} className="pl-notice error" style={{ marginTop: 10 }}>{e.message}</div>)}
    {parsed && parsed.issues.filter(i => i.severity === "warning").map((e, i) => <div key={i} className="pl-notice warning" style={{ marginTop: 10 }}>{e.message}</div>)}
    {preview && c && errors.length === 0 && <>
      <div className="pl-kpis" style={{ marginTop: 14 }}>
        <Kpi label="Records uploaded" value={String(preview.total)} /><Kpi label="Will be updated" value={String(c.update)} tone="good" />
        <Kpi label="Unmatched POs" value={String(c.unmatched_po + c.description_mismatch)} tone={c.unmatched_po + c.description_mismatch ? "warn" : "good"} sub="PO or description not found" />
        <Kpi label="Invalid machine" value={String(c.invalid_machine + c.completed)} tone={c.invalid_machine + c.completed ? "bad" : "good"} />
        <Kpi label="Duplicates / conflicts" value={String(c.duplicate + c.conflict)} tone={c.duplicate + c.conflict ? "warn" : "good"} />
      </div>
      <div className="pl-toolbar">
        {parsed && parsed.hasDescription && <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={ignoreDesc} onChange={e => setIgnoreDesc(e.target.checked)} /> Match on PO only (ignore the description)</label>}
        <select className="pl-select" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All records</option>{(Object.keys(ALLOC_LABEL) as AllocStatus[]).filter(k => c[k] > 0).map(k => <option key={k} value={k}>{ALLOC_LABEL[k][0]} ({c[k]})</option>)}</select>
        <span className="grow" />
        <button className="pl-btn small" onClick={report}><Download size={14} />Preview report (CSV)</button>
      </div>
      <div className="pl-tablewrap" style={{ maxHeight: 360 }}><table className="pl-table">
        <thead><tr><th>Row</th><th>PO</th><th>Material Description</th><th>Machine No</th><th>Current</th><th>Result</th><th>Detail</th></tr></thead>
        <tbody>{shown.map(i => <tr key={i.rowNo}><td>{i.rowNo}</td><td><b>{i.po}</b></td><td style={{ maxWidth: 260, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={i.description}>{i.description}</td><td>{i.machine}</td><td>{i.currentMachine ?? "-"}</td>
          <td><span className={`pl-pill ${ALLOC_LABEL[i.status][1]}`}>{ALLOC_LABEL[i.status][0]}</span></td><td style={{ fontSize: 12 }}>{i.message}</td></tr>)}</tbody></table></div>
      <div className="pl-toolbar" style={{ marginTop: 12 }}>
        <button className="pl-btn primary" disabled={busy || !canChangeMachines || c.update === 0} onClick={() => void apply()}><CheckCircle2 size={16} />{busy ? "Saving..." : `Apply ${c.update} update(s) and save to the database`}</button>
        <button className="pl-btn" onClick={() => setParsed(null)}>Cancel</button>
        <CountPills items={[["updated", c.update, "green"], ["unmatched", c.unmatched_po, "red"], ["mismatch", c.description_mismatch, "amber"], ["invalid machine", c.invalid_machine, "red"]]} />
      </div>
      {busy && <div className="pl-meter"><i style={{ width: "100%", animation: "pl-pulse 1.1s ease-in-out infinite" }} /></div>}
    </>}
    <h4 style={{ margin: "18px 0 6px" }}>Upload history</h4>
    <BatchHistory batches={batches} empty="No machine allocation upload yet." />
  </div>;
}

// ------------------------------------------------------------------------------------------------
// PO -> KO mapping upload
// ------------------------------------------------------------------------------------------------
export function PoKoPanel({ doc }: { doc: PlanDoc }) {
  const { canUpload, savePoKo, busy, setNotice } = usePlan();
  const [parsed, setParsed] = usePersistentState<Parsed<KoFileRow> | null>("wk-ui:poko:parsed", null, false);
  const [saveUnmatched, setSaveUnmatched] = usePersistentState("wk-ui:poko:saveUnmatched", true);
  const [filter, setFilter] = usePersistentState<string>("wk-ui:poko:filter", "all");
  const [reading, setReading] = useState(false);
  const [history, setHistory] = useState<UploadBatch[]>([]);

  const loadHistory = () => { void listPoKoBatches().then(setHistory).catch(() => { /* history is optional */ }); };
  useEffect(loadHistory, []);

  const onFile = async (f: File) => {
    setReading(true);
    try {
      const p = await parsePoKoFile(f);
      const hash = await hashValue(p.rows.map(r => [r.po, r.ko]));
      setParsed({ fileName: f.name, rows: p.rows, issues: p.issues, hash, hasDescription: false });
    } catch (e) { setNotice({ kind: "error", text: `Could not read the file: ${e instanceof Error ? e.message : String(e)}` }); }
    finally { setReading(false); }
  };
  const preview = useMemo(() => (parsed ? previewPoKo(doc, parsed.rows) : null), [doc, parsed]);
  const errors = parsed ? parsed.issues.filter(i => i.severity === "error") : [];
  const c = preview ? preview.counts : null;
  const shown = preview ? preview.items.filter(i => filter === "all" || i.status === filter || (filter === "unmatched" && !i.inPlan && (i.status === "new" || i.status === "updated" || i.status === "unchanged"))) : [];
  const toSave = preview && c ? preview.items.filter(i => (i.status === "new" || i.status === "updated") && (saveUnmatched || i.inPlan)).length : 0;

  const apply = async () => {
    if (!preview || !parsed) return;
    const ok = await savePoKo(preview.items, saveUnmatched, { fileName: parsed.fileName, fileHash: parsed.hash });
    if (ok) { setParsed(null); loadHistory(); }
  };

  return <div>
    <p className="pl-sub-t">Upload the <b>PO→KO</b> sheet: <b>Legacy No.</b> is the KO and <b>Production Ord.</b> is the PO. The PO is the unique key: a PO that already has a KO is updated, never duplicated, and you can upload only the new or changed rows later. The KO is then shown beside the PO everywhere.</p>
    {!canUpload && <div className="pl-notice error">Only admin and user accounts can upload reference data.</div>}
    <FileDrop title="Drop the PO→KO Excel here, or click to browse" hint="Legacy No. (KO) | Production Ord. (PO)" busy={reading} onFile={f => void onFile(f)} fileName={parsed?.fileName} />
    {parsed && errors.map((e, i) => <div key={i} className="pl-notice error" style={{ marginTop: 10 }}>{e.message}</div>)}
    {preview && c && errors.length === 0 && <>
      <div className="pl-kpis" style={{ marginTop: 14 }}>
        <Kpi label="Rows read" value={String(preview.total)} /><Kpi label="New mappings" value={String(c.new)} tone="good" /><Kpi label="Updated" value={String(c.updated)} />
        <Kpi label="Unchanged" value={String(c.unchanged)} /><Kpi label="PO not in this plan" value={String(preview.unmatched)} tone={preview.unmatched ? "warn" : "good"} sub="reported separately" />
        <Kpi label="Duplicates / conflicts" value={String(c.duplicate + c.conflict + c.invalid_row)} tone={c.conflict + c.invalid_row ? "bad" : undefined} />
      </div>
      {preview.sharedKo > 0 && <div className="pl-notice warning"><b>{preview.sharedKo}</b> KO number(s) belong to more than one PO. The production sheet finds a PO through its KO, so a shared KO is ambiguous - check the source.</div>}
      <div className="pl-toolbar">
        <label style={{ fontSize: 12.5 }}><input type="checkbox" checked={saveUnmatched} onChange={e => setSaveUnmatched(e.target.checked)} /> Also save mappings of POs that are not in this plan (kept for future orders)</label>
        <select className="pl-select" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All rows</option><option value="unmatched">PO not in this plan ({preview.unmatched})</option>{(Object.keys(KO_LABEL) as KoStatus[]).filter(k => c[k] > 0).map(k => <option key={k} value={k}>{KO_LABEL[k][0]} ({c[k]})</option>)}</select>
      </div>
      <div className="pl-tablewrap" style={{ maxHeight: 340 }}><table className="pl-table">
        <thead><tr><th>Row</th><th>Production Ord. (PO)</th><th>Legacy No. (KO)</th><th>Result</th><th>In this plan?</th><th>Detail</th></tr></thead>
        <tbody>{shown.slice(0, 500).map(i => <tr key={i.rowNo}><td>{i.rowNo}</td><td><b>{i.po}</b></td><td>{i.ko}</td><td><span className={`pl-pill ${KO_LABEL[i.status][1]}`}>{KO_LABEL[i.status][0]}</span></td><td>{i.inPlan ? "yes" : <span className="pl-pill amber">no</span>}</td><td style={{ fontSize: 12 }}>{i.message}</td></tr>)}</tbody></table></div>
      {shown.length > 500 && <div style={{ fontSize: 12, color: "#78857f" }}>Showing the first 500 of {shown.length} rows.</div>}
      <div className="pl-toolbar" style={{ marginTop: 12 }}>
        <button className="pl-btn primary" disabled={busy || !canUpload || toSave === 0} onClick={() => void apply()}><CheckCircle2 size={16} />{busy ? "Saving..." : `Save ${toSave} mapping(s) to the database`}</button>
        <button className="pl-btn" onClick={() => setParsed(null)}>Cancel</button>
      </div>
      {busy && <div className="pl-meter"><i style={{ width: "100%", animation: "pl-pulse 1.1s ease-in-out infinite" }} /></div>}
    </>}
    <div className="pl-grid pl-g2" style={{ marginTop: 18 }}>
      <div><h4 style={{ margin: "0 0 6px" }}>Current mapping</h4>
        <div className="pl-card" style={{ padding: 12 }}><b style={{ fontSize: 22, color: "#0F3D3E" }}>{doc.poKo.length.toLocaleString()}</b> PO to KO links stored; <b>{doc.orders.filter(o => doc.poKo.some(r => r.poNumber === o.poNumber)).length}</b> of {doc.orders.length} orders of this plan have a KO.
          <div style={{ marginTop: 8 }}><Meter value={doc.orders.length ? doc.orders.filter(o => doc.poKo.some(r => r.poNumber === o.poNumber)).length / doc.orders.length : 0} /></div></div></div>
      <div><h4 style={{ margin: "0 0 6px" }}>Upload history</h4><BatchHistory batches={history} empty="No PO to KO upload yet." /></div>
    </div>
  </div>;
}
