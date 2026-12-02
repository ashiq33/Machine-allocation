import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Info, UploadCloud, XCircle } from "lucide-react";
import { usePlan } from "../PlanContext";
import { Kpi, Title, monthLabel, n0 } from "../ui";
import type { ParsedWorkbook } from "../../lib/planning/parse";
import { crossValidate, kindLabel, parseWorkbookFile } from "../../lib/planning/parse";
import type { PoKoRow, RateRow, ValidationIssue } from "../../lib/planning/types";
import type { PlanDoc, PlanOrder } from "../../lib/planning/plan";
import { computePlan, emptyDoc, mergeUploadedOrders, newId, validatePlan } from "../../lib/planning/plan";
import type { UploadDiff } from "../../lib/planning/plan";
import { usePersistentState } from "../usePersistent";
import type { NewUpload } from "../../lib/planning/db";
import { loadLatestUpload, loadPlan } from "../../lib/planning/db";
import { downloadValidationCsv } from "../../lib/planning/export";
import type { RawRoll } from "../../lib/planning/parse";
import { monthStartIso, todayIso } from "../../lib/planning/dates";

function templateDownload() {
  const wb = XLSX.utils.book_new();
  const orders = XLSX.utils.aoa_to_sheet([["Material Code", "Production Order", "Material Description", "Order Qty"], ["GK0000000", "200000000", "10001 0 0 2BAR 28G SAMPLE FABRIC DESCRIPTION", 10000]]);
  XLSX.utils.book_append_sheet(wb, orders, "Production upload");
  const rates = XLSX.utils.aoa_to_sheet([["GrgProduct", "Mtr/Day"], ["10001-0-0", 9874]]);
  XLSX.utils.book_append_sheet(wb, rates, "Production PDAY");
  XLSX.writeFile(wb, "Production_upload_template.xlsx");
}

export default function UploadPage() {
  const { canUpload, machines, plans, doc, confirmUpload, busy, who, setNotice } = usePlan();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  // These survive a change of sidebar page (and the month/choices also a refresh): the half-finished upload is not lost when you look at another section.
  const [parsed, setParsed] = usePersistentState<ParsedWorkbook[]>("wk-ui:upload:parsed", [], false);
  const [reading, setReading] = useState(false);
  const [over, setOver] = useState(false);
  const [month, setMonth] = usePersistentState("wk-ui:upload:month", "");
  const [target, setTarget] = usePersistentState<"update" | "new">("wk-ui:upload:target", "update");
  const [removeAbsent, setRemoveAbsent] = usePersistentState("wk-ui:upload:removeAbsent", false);
  const [confirming, setConfirming] = useState(false);
  const [storedRates, setStoredRates] = useState<RateRow[] | null>(null);
  const [storedPoKo, setStoredPoKo] = useState<PoKoRow[] | null>(null);
  const [baseDoc, setBaseDoc] = useState<PlanDoc | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = (await loadLatestUpload("rates")) as RateRow[] | null;
        const k = (await loadLatestUpload("poko")) as PoKoRow[] | null;
        if (alive) { setStoredRates(r); setStoredPoKo(k); }
      } catch { /* stored master data is optional */ }
    })();
    return () => { alive = false; };
  }, []);

  const merged = useMemo(() => {
    const out = { orders: [] as ParsedWorkbook["orders"], rates: [] as RateRow[], poKo: [] as PoKoRow[], rolls: [] as RawRoll[], hasOrders: false, hasRates: false, hasPoKo: false, hasProgress: false, files: [] as Array<{ kind: NewUpload["kind"]; fileName: string; rows: number; payload: unknown }> };
    parsed.forEach(p => {
      if (p.sheets.some(s => s.kind === "orders")) { out.orders = p.orders; out.hasOrders = true; out.files.push({ kind: "orders", fileName: p.fileName, rows: p.orders.length, payload: p.orders }); }
      if (p.sheets.some(s => s.kind === "rates")) { out.rates = p.rates; out.hasRates = true; out.files.push({ kind: "rates", fileName: p.fileName, rows: p.rates.length, payload: p.rates }); }
      if (p.sheets.some(s => s.kind === "poko")) { out.poKo = p.poKo; out.hasPoKo = true; out.files.push({ kind: "poko", fileName: p.fileName, rows: p.poKo.length, payload: p.poKo }); }
      if (p.sheets.some(s => s.kind === "progress")) { out.rolls = p.rolls; out.hasProgress = true; out.files.push({ kind: "progress", fileName: p.fileName, rows: p.rolls.length, payload: p.rolls }); }
    });
    return out;
  }, [parsed]);

  // guess the plan month: from production dates, else the open plan, else today
  useEffect(() => {
    if (month !== "" || parsed.length === 0) return;
    const counts: Record<string, number> = {};
    merged.rolls.forEach(r => { if (r.prodDate) counts[r.prodDate.slice(0, 7)] = (counts[r.prodDate.slice(0, 7)] ?? 0) + 1; });
    const best = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    setMonth(best ?? (doc ? doc.planMonth.slice(0, 7) : todayIso().slice(0, 7)));
  }, [parsed, merged, month, doc]);

  const existing = useMemo(() => plans.filter(p => p.planMonth.slice(0, 7) === month).sort((a, b) => b.version - a.version), [plans, month]);
  const existingTop = existing.length ? existing[0] : null;
  const mustUpdate = !merged.hasOrders; // progress / rates only -> must be applied to an existing plan
  const effectiveTarget: "update" | "new" = mustUpdate ? "update" : existingTop ? target : "new";

  useEffect(() => {
    let alive = true;
    setBaseDoc(null);
    if (!existingTop || effectiveTarget !== "update") return;
    if (doc && doc.id === existingTop.id) { setBaseDoc(doc); return; }
    void loadPlan(existingTop.id, machines).then(d => { if (alive) setBaseDoc(d); }).catch(() => { /* shown below */ });
    return () => { alive = false; };
  }, [existingTop, effectiveTarget, doc, machines]);

  const mergeInfo = useMemo<{ diff: UploadDiff | null }>(() => ({ diff: null }), []);
  void mergeInfo;
  const built = useMemo<{ doc: PlanDoc | null; diff: UploadDiff | null }>(() => {
    if (parsed.length === 0 || month === "") return { doc: null, diff: null };
    if (mustUpdate && !baseDoc) return { doc: null, diff: null };
    const monthIso = month + "-01";
    const base = effectiveTarget === "update" ? baseDoc : null;
    let diff: UploadDiff | null = null;
    const d: PlanDoc = base ? { ...base, orders: base.orders.map(o => ({ ...o })), pendingHistory: [] } : emptyDoc(monthIso, machines);
    if (!base) {
      d.planMonth = monthStartIso(monthIso);
      d.version = 0; // the database chooses the next free version number for this month when the plan is saved
      if (doc && doc.planMonth.slice(0, 7) === month) { d.params = { ...doc.params }; d.settings = { ...doc.settings }; }
    }
    if (merged.hasOrders) {
      if (base) {
        const m = mergeUploadedOrders(base.orders, merged.orders, removeAbsent);
        d.orders = m.orders;
        diff = m.diff;
        const gone = new Set(m.diff.removed);
        d.manualConfirmations = (base.manualConfirmations ?? []).filter(c => !gone.has(c.poNumber));
      } else {
        d.orders = merged.orders.map((r, i) => ({ source: "upload" as const, line: i + 1, poNumber: r.poNumber, materialCode: r.materialCode, description: r.description, qty: r.qty, priority: null, dueDate: null,
          lockedMachine: null, sortKeyOverride: null, schedStart: null, schedEnd: null }));
      }
    }
    d.rates = merged.hasRates ? merged.rates : base && base.rates.length ? base.rates : storedRates ?? [];
    d.poKo = merged.hasPoKo ? merged.poKo : base && base.poKo.length ? base.poKo : storedPoKo ?? [];
    d.rolls = merged.hasProgress ? merged.rolls : base ? base.rolls : [];
    d.pendingHistory = [{ id: newId(), at: new Date().toISOString(), by: who, poNumber: "*", action: "upload", fromMachine: null, toMachine: null,
      detail: `Uploaded: ${parsed.map(p => p.fileName).join(", ")} (${base ? "updated plan v" + base.version : "new plan version"})` }];
    return { doc: d, diff };
  }, [parsed, month, merged, baseDoc, effectiveTarget, machines, doc, storedRates, storedPoKo, mustUpdate, who, removeAbsent]);
  const candidate = built.doc;
  const diff = built.diff;

  const comp = useMemo(() => (candidate && candidate.orders.length ? computePlan(candidate) : null), [candidate]);

  const issues = useMemo<ValidationIssue[]>(() => {
    const out: ValidationIssue[] = [];
    parsed.forEach(p => out.push(...p.issues));
    if (candidate) {
      out.push(...crossValidate({ orders: merged.orders, rates: candidate.rates, hasRatesSource: candidate.rates.length > 0, hasOrders: candidate.orders.length > 0 }));
      if (merged.hasProgress && candidate.poKo.length === 0 && merged.rolls.every(r => r.poOverride === "")) {
        out.push({ severity: "error", sheet: "PO to KO", row: null, field: "mapping", message: "Production rolls were uploaded but no PO->KO mapping (Legacy No. / Production Ord.) is available, so production cannot be matched to orders." });
      }
      // plan-level findings (unallocated orders, overloads...) are shown as warnings: they are visible after CONFIRM instead of blocking it
      if (comp) out.push(...validatePlan(candidate, comp).map(i => (i.severity === "error" ? { ...i, severity: "warning" as const } : i)));
    }
    if (mustUpdate && parsed.length > 0 && !existingTop) out.push({ severity: "error", sheet: "upload", row: null, field: "plan", message: `This file has no production orders and no plan exists for ${month ? monthLabel(month + "-01") : "this month"} yet. Upload the orders sheet first.` });
    if (candidate && candidate.orders.length === 0 && merged.hasOrders) out.push({ severity: "error", sheet: "Production upload", row: null, field: "orders", message: "The orders sheet contains no production orders." });
    return out;
  }, [parsed, candidate, comp, merged, mustUpdate, existingTop, month]);

  const errors = issues.filter(i => i.severity === "error");
  const warnings = issues.filter(i => i.severity === "warning");

  const addFiles = async (files: FileList | File[]) => {
    setReading(true);
    try {
      const list: ParsedWorkbook[] = [];
      for (const f of Array.from(files)) list.push(await parseWorkbookFile(f, machines.map(m => m.machineNo)));
      setParsed(prev => [...prev, ...list]);
    } catch (e) { setNotice({ kind: "error", text: `Could not read the file: ${e instanceof Error ? e.message : String(e)}` }); }
    finally { setReading(false); }
  };

  const reset = () => { setParsed([]); setMonth(""); setBaseDoc(null); if (input.current) input.current.value = ""; };

  const confirm = async () => {
    if (!candidate || errors.length > 0) return;
    if (confirming) return; // ignore repeated clicks
    setConfirming(true);
    try {
      const uploads: NewUpload[] = merged.files.map(f => ({ kind: f.kind, fileName: f.fileName, rows: f.rows, payload: f.payload, clientId: newId() }));
      const ok = await confirmUpload(candidate, uploads);
      if (ok) { reset(); navigate("/allocation"); }
    } finally { setConfirming(false); }
  };

  if (!canUpload) return <div className="pl-card pl-empty"><h3>Upload is not available for your role</h3><p>Only administrators and users can upload production files. You can still view the plan under Allocation Results and the Gantt chart.</p></div>;

  const t = comp?.final.totals;
  return <>
    <Title title="Order Upload" subtitle="Upload the monthly ORDERS Excel file (PO number, material description, order quantity and the rate / production-progress / PO-KO sheets of your workbook). Worksheets are recognised by their columns. To load actual produced quantities use Production Upload. Nothing is saved until you press CONFIRM."
      action={<button className="pl-btn" onClick={templateDownload}><Download size={15} />Download template</button>} />

    <div className={`pl-drop ${over ? "over" : ""}`} onClick={() => input.current?.click()}
      onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files); }}>
      <UploadCloud size={34} />
      <h3 style={{ margin: "8px 0 4px", color: "#0F3D3E" }}>{reading ? "Reading workbook..." : "Drop Excel files here or click to browse"}</h3>
      <p style={{ margin: 0, fontSize: 13 }}>Production upload only, Production upload + Production PDAY, or an updated version of an earlier file. You can add several files.</p>
      <input ref={input} type="file" accept=".xlsx,.xlsm,.xls" multiple hidden onChange={e => { if (e.target.files && e.target.files.length) void addFiles(e.target.files); }} />
    </div>

    {parsed.length > 0 && <>
      <div className="pl-grid pl-g2" style={{ marginTop: 16 }}>
        <div className="pl-card">
          <h3>Files and worksheets found</h3>
          <p className="pl-sub-t">Each worksheet is identified by its headers, so sheet names do not need to match exactly.</p>
          {parsed.map((p, i) => <div key={i} style={{ marginBottom: 10 }}>
            <b style={{ fontSize: 13 }}><FileSpreadsheet size={14} style={{ verticalAlign: -2 }} /> {p.fileName}</b>
            {p.sheets.length === 0 && <div className="pl-pill red" style={{ marginLeft: 8 }}>no supported worksheet</div>}
            {p.sheets.map(s => <div key={s.sheetName} style={{ fontSize: 12.5, margin: "3px 0 0 18px" }}><span className="pl-pill green">{s.sheetName}</span> {kindLabel(s.kind)} - {s.rowCount.toLocaleString()} rows</div>)}
          </div>)}
          <button className="pl-btn small" onClick={reset}>Clear files</button>
        </div>
        <div className="pl-card">
          <h3>Plan settings</h3>
          <p className="pl-sub-t">Monthly data is kept separate; earlier months are never deleted.</p>
          <label className="pl-label-f">Plan month</label>
          <input className="pl-input" type="month" value={month} onChange={e => setMonth(e.target.value)} />
          {month !== "" && existingTop && !mustUpdate && <div style={{ marginTop: 12 }}>
            <label className="pl-label-f">A plan for {monthLabel(month + "-01")} already exists (version {existingTop.version}, {existingTop.status})</label>
            <label style={{ display: "block", fontSize: 13, margin: "4px 0" }}><input type="radio" checked={effectiveTarget === "update"} onChange={() => setTarget("update")} /> Update version {existingTop.version} - orders are matched by PO number (no duplicates), manual machine changes are kept</label>
            <label style={{ display: "block", fontSize: 13 }}><input type="radio" checked={effectiveTarget === "new"} onChange={() => setTarget("new")} /> Save as a NEW version - the database picks the next free version number; version {existingTop.version} stays in history</label>
          </div>}
          {mustUpdate && existingTop && <div className="pl-notice info" style={{ marginTop: 12 }}><Info size={16} />This file has no order list, so it will update the existing plan for {monthLabel(month + "-01")} (production progress / rates).</div>}
          {merged.hasOrders && !merged.hasRates && <div className="pl-notice info" style={{ marginTop: 12 }}><Info size={16} />No rate sheet in these files - {candidate && candidate.rates.length ? `using the ${candidate.rates.length} stored Production PDAY rates.` : "no stored rates were found."}</div>}
        </div>
      </div>

      {diff && merged.hasOrders && <div className="pl-card" style={{ marginTop: 16 }}>
        <h3>What this upload changes in version {baseDoc?.version}</h3>
        <p className="pl-sub-t">Orders are matched by PO number, so uploading the same file twice changes nothing.</p>
        <div className="pl-toolbar" style={{ marginBottom: 6 }}>
          <span className="pl-pill green">{diff.added.length} new</span><span className="pl-pill blue">{diff.updated.length} updated</span><span className="pl-pill grey">{diff.unchanged} unchanged</span>
          <span className={`pl-pill ${diff.absent.length ? "amber" : "grey"}`}>{diff.absent.length} not in file</span>{diff.keptManual.length > 0 && <span className="pl-pill violet">{diff.keptManual.length} typed manually (kept)</span>}
        </div>
        {diff.absent.length > 0 && <label style={{ display: "block", fontSize: 13, margin: "6px 0" }}><input type="checkbox" checked={removeAbsent} onChange={e => setRemoveAbsent(e.target.checked)} /> Remove the {diff.absent.length} order(s) that are in the plan but not in this file</label>}
        <div style={{ maxHeight: 150, overflow: "auto", fontSize: 12.5 }}>
          {diff.added.slice(0, 15).map(p => <div key={"a" + p}>+ new PO {p}</div>)}
          {diff.updated.slice(0, 15).map(u => <div key={"u" + u.po}>~ PO {u.po}: {u.changes}</div>)}
          {diff.absent.slice(0, 15).map(p => <div key={"r" + p} style={{ color: removeAbsent ? "#b91c1c" : "#78857f" }}>{removeAbsent ? "- removed" : "= kept (not in file)"} PO {p}</div>)}
        </div>
      </div>}

      {t && <div className="pl-kpis" style={{ marginTop: 16 }}>
        <Kpi label="Orders (PO)" value={n0(t.poCount)} />
        <Kpi label="Total order qty (m)" value={n0(t.totalOrderQty)} />
        <Kpi label="Confirmed production (m)" value={n0(t.totalConfirmedQty)} sub={`${t.completed} completed / ${t.inProgress} in progress`} />
        <Kpi label="Remaining (m)" value={n0(t.totalRemainingQty)} />
        <Kpi label="Unallocated" value={n0(t.unallocated)} tone={t.unallocated ? "bad" : "good"} />
        <Kpi label="Machine utilization" value={`${(t.utilization * 100).toFixed(1)}%`} />
      </div>}

      <div className="pl-card" style={{ marginTop: 16 }}>
        <div className="pl-toolbar" style={{ marginBottom: 6 }}>
          <h3 style={{ margin: 0 }}>Validation</h3>
          <span className={`pl-pill ${errors.length ? "red" : "green"}`}>{errors.length} error{errors.length === 1 ? "" : "s"}</span>
          <span className={`pl-pill ${warnings.length ? "amber" : "grey"}`}>{warnings.length} warning{warnings.length === 1 ? "" : "s"}</span>
          <span className="grow" />
          <button className="pl-btn small" disabled={issues.length === 0} onClick={() => downloadValidationCsv(issues, `validation_${month || "upload"}.csv`)}><Download size={14} />Validation report (CSV)</button>
        </div>
        {issues.length === 0 && <div className="pl-notice success"><CheckCircle2 size={16} />All checks passed.</div>}
        <div style={{ maxHeight: 280, overflow: "auto" }}>
          {issues.map((i, k) => <div className="pl-issue" key={k}>
            {i.severity === "error" ? <XCircle size={16} color="#b91c1c" style={{ flex: "none" }} /> : i.severity === "warning" ? <AlertTriangle size={16} color="#b45309" style={{ flex: "none" }} /> : <Info size={16} color="#0f766e" style={{ flex: "none" }} />}
            <span><b>{i.sheet}{i.row ? ` row ${i.row}` : ""}</b> - {i.message}</span>
          </div>)}
        </div>
      </div>

      <div className="pl-toolbar" style={{ marginTop: 16 }}>
        <button className="pl-btn primary" disabled={busy || confirming || errors.length > 0 || !candidate} onClick={() => void confirm()}><CheckCircle2 size={16} />{confirming ? "Saving..." : "CONFIRM and allocate"}</button>
        {errors.length > 0 && <span className="pl-pill red">Fix the {errors.length} error(s) above first - invalid data is never silently accepted.</span>}
      </div>
    </>}
  </>;
}
