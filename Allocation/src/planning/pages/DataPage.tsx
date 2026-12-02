import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { UploadCloud } from "lucide-react";
import { usePlan } from "../PlanContext";
import { Kpi, PlanGate, PlanHeader, Title, n0 } from "../ui";
import { kindLabel, parseWorkbookFile } from "../../lib/planning/parse";
import type { NewUpload } from "../../lib/planning/db";
import { newId } from "../../lib/planning/plan";

export default function DataPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} />}</PlanGate>;
}

function Inner({ doc, comp }: { doc: NonNullable<ReturnType<typeof usePlan>["doc"]>; comp: NonNullable<ReturnType<typeof usePlan>["comp"]> }) {
  const { canUpload, updateDoc, queueUploads, machines, setNotice, dirty } = usePlan();
  const ref = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const rates = useMemo(() => doc.rates.filter(r => r.greigeId.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 200), [doc.rates, q]);

  const apply = async (files: FileList) => {
    setBusy(true);
    try {
      for (const f of Array.from(files)) {
        const p = await parseWorkbookFile(f, machines.map(m => m.machineNo));
        const errs = p.issues.filter(i => i.severity === "error");
        if (errs.length) { setNotice({ kind: "error", text: `${f.name}: ${errs[0].message}${errs.length > 1 ? ` (+${errs.length - 1} more errors - nothing was applied)` : ""}` }); continue; }
        const ups: NewUpload[] = [];
        let msg = "";
        if (p.sheets.some(s => s.kind === "orders")) msg += "The orders sheet was ignored here - use Order Upload to change the order list. ";
        if (p.sheets.some(s => s.kind === "rates")) { updateDoc(d => ({ ...d, rates: p.rates })); ups.push({ kind: "rates", fileName: f.name, rows: p.rates.length, payload: p.rates, clientId: newId() }); msg += `${p.rates.length} rates loaded. `; }
        if (p.sheets.some(s => s.kind === "poko")) { updateDoc(d => ({ ...d, poKo: p.poKo })); ups.push({ kind: "poko", fileName: f.name, rows: p.poKo.length, payload: p.poKo, clientId: newId() }); msg += `${p.poKo.length} PO-KO links loaded. `; }
        if (p.sheets.some(s => s.kind === "progress")) { updateDoc(d => ({ ...d, rolls: p.rolls })); ups.push({ kind: "progress", fileName: f.name, rows: p.rolls.length, payload: p.rolls, clientId: newId() }); msg += `${p.rolls.length} production rolls loaded. `; }
        if (ups.length) queueUploads(ups);
        setNotice({ kind: ups.length ? "success" : "warning", text: (msg || "Nothing in this file could be applied.") + (ups.length ? "Press Save changes to store them." : "") });
      }
    } finally { setBusy(false); if (ref.current) ref.current.value = ""; }
  };

  const orphan = new Map<string, number>();
  comp.unmatchedRolls.forEach(r => orphan.set(r.knitOrder, (orphan.get(r.knitOrder) ?? 0) + r.mtrs));

  return <>
    <Title title="Excel Upload / Data Management" subtitle="Inspect and replace the reference data behind the plan: Production PDAY rates, the PO to Knit-Order map and the production rolls. To replace the order list, use Order Upload; to upload produced quantities, use Production Upload."
      action={<Link className="pl-btn" to="/upload">Order Upload</Link>} />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Orders" value={n0(doc.orders.length)} /><Kpi label="Rates (Production PDAY)" value={n0(doc.rates.length)} tone={doc.rates.length ? undefined : "bad"} />
      <Kpi label="PO to KO links" value={n0(doc.poKo.length)} /><Kpi label="Production rolls" value={n0(doc.rolls.length)} />
      <Kpi label="Unmatched rolls" value={n0(comp.unmatchedRolls.length)} tone={comp.unmatchedRolls.length ? "warn" : "good"} /><Kpi label="Duplicate roll IDs" value={n0(comp.duplicateRollIds.length)} tone={comp.duplicateRollIds.length ? "warn" : "good"} />
    </div>
    {canUpload && <div className="pl-card" style={{ marginBottom: 16 }}>
      <h3>Replace reference data in this plan</h3><p className="pl-sub-t">Upload a workbook containing the sheets you want to refresh ({kindLabel("rates")}; {kindLabel("progress")}; {kindLabel("poko")}). Matching is by column headers. Review, then press Save changes.</p>
      <div className="pl-toolbar"><button className="pl-btn primary" disabled={busy} onClick={() => ref.current?.click()}><UploadCloud size={15} />{busy ? "Reading..." : "Choose Excel file"}</button>{dirty && <span className="pl-pill amber">Unsaved changes - use Save changes on any planning page</span>}</div>
      <input ref={ref} type="file" accept=".xlsx,.xlsm,.xls" multiple hidden onChange={e => { if (e.target.files && e.target.files.length) void apply(e.target.files); }} />
    </div>}
    <div className="pl-grid pl-g2">
      <div className="pl-card"><h3>Production PDAY rates</h3><p className="pl-sub-t">Meters per 16-hour day = Mtr/Day / 24 x 16. {comp.rateMissingGreiges.length > 0 && <b style={{ color: "#b91c1c" }}>{comp.rateMissingGreiges.length} greige(s) used by orders have no rate.</b>}</p>
        <input className="pl-input" placeholder="Search greige ID" value={q} onChange={e => setQ(e.target.value)} style={{ marginBottom: 8 }} />
        <div className="pl-tablewrap" style={{ maxHeight: 360 }}><table className="pl-table"><thead><tr><th>Greige</th><th className="num">Mtr/Day</th><th className="num">m / 16 h</th></tr></thead><tbody>{rates.map(r => <tr key={r.greigeId}><td>{r.greigeId}</td><td className="num">{n0(r.mtrPerDay)}</td><td className="num">{((r.mtrPerDay / 24) * 16).toFixed(1)}</td></tr>)}</tbody></table></div></div>
      <div className="pl-card"><h3>Data problems found</h3><p className="pl-sub-t">Nothing is dropped silently.</p>
        {comp.rateMissingGreiges.length === 0 && comp.unmatchedRolls.length === 0 && comp.duplicateRollIds.length === 0 && <div className="pl-notice success">No data problems.</div>}
        {comp.rateMissingGreiges.map(g => <div key={g} className="pl-issue"><span className="pl-pill red">no rate</span>{g}</div>)}
        {Array.from(orphan.entries()).slice(0, 30).map(([k, v]) => <div key={k} className="pl-issue"><span className="pl-pill amber">unmatched KO</span>Knit order {k}: {n0(v)} m not linked to any PO</div>)}
        {comp.duplicateRollIds.slice(0, 30).map(k => <div key={k} className="pl-issue"><span className="pl-pill amber">duplicate</span>Roll {k} appears more than once</div>)}
      </div>
    </div>
  </>;
}
