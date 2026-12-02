import { useMemo, useState } from "react";
import { Edit3, Plus, Search, Trash2 } from "lucide-react";
import { usePlan } from "../PlanContext";
import { ChangeBar, GaugePill, Kpi, MachineSelect, Meter, Modal, PlanGate, PlanHeader, StatusPill, Title, n0, pct } from "../ui";
import { usePersistentState } from "../usePersistent";
import { AllocUploadPanel, PoKoPanel } from "../UploadPanels";
import { barGaugeFromDescription, gaugeOf } from "../../lib/planning/derive";
import type { Computed, PlanDoc } from "../../lib/planning/plan";
import type { OrderResult } from "../../lib/planning/types";

export default function OrdersPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} orders={comp.final.orders} rollsByPo={comp.rolls} />}</PlanGate>;
}

interface RollLite { poNumber: string; mtrs: number; rollId: string }

function Inner({ doc, comp, orders, rollsByPo }: { doc: PlanDoc; comp: Computed; orders: OrderResult[]; rollsByPo: RollLite[] }) {
  const { canEditOrders, canChangeMachines, addOrder, updateOrder, deleteOrder, addConfirmation, removeConfirmation, changeMachine, busy } = usePlan();
  const [q, setQ] = usePersistentState("wk-ui:orders:q", "");
  const [status, setStatus] = usePersistentState("wk-ui:orders:status", "all");
  const [gauge, setGauge] = usePersistentState("wk-ui:orders:gauge", "all");
  const [source, setSource] = usePersistentState("wk-ui:orders:source", "all");
  const [tab, setTab] = usePersistentState<"orders" | "alloc" | "poko">("wk-ui:orders:tab", "orders");
  const [form, setForm] = useState<{ mode: "add" | "edit"; po: string; newPo: string; material: string; description: string; qty: string } | null>(null);
  const [conf, setConf] = useState<{ po: string; qty: string; date: string; machine: string; note: string } | null>(null);

  const sourceBy = useMemo(() => { const m = new Map<string, string>(); doc.orders.forEach(o => m.set(o.poNumber, o.source)); return m; }, [doc.orders]);
  const uploadedBy = useMemo(() => { const m = new Map<string, number>(); rollsByPo.forEach(r => { if (!r.rollId.startsWith("MANUAL-")) m.set(r.poNumber, (m.get(r.poNumber) ?? 0) + r.mtrs); }); return m; }, [rollsByPo]);
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return orders.filter(r => {
      if (term && !(r.poNumber.toLowerCase().includes(term) || r.ko.toLowerCase().includes(term) || r.description.toLowerCase().includes(term) || r.materialCode.toLowerCase().includes(term))) return false;
      if (status !== "all" && r.status !== status && r.state !== status) return false;
      if (gauge !== "all" && r.gauge !== gauge) return false;
      if (source !== "all" && sourceBy.get(r.poNumber) !== source) return false;
      return true;
    });
  }, [orders, q, status, gauge, source, sourceBy]);
  const t = { done: orders.filter(r => r.status === "Completed").length, prog: orders.filter(r => r.status === "In progress").length, none: orders.filter(r => r.status === "Not started").length, un: orders.filter(r => r.state === "UNALLOCATED").length };
  const manualConfs = conf ? doc.manualConfirmations.filter(m => m.poNumber === conf.po) : [];
  const confOrder = conf ? orders.find(r => r.poNumber === conf.po) ?? null : null;

  const submitForm = () => {
    if (!form) return;
    const qty = Number(form.qty);
    const ok = form.mode === "add"
      ? addOrder({ poNumber: form.newPo, materialCode: form.material, description: form.description, qty })
      : updateOrder(form.po, { poNumber: form.newPo, materialCode: form.material, description: form.description, qty });
    if (ok) setForm(null);
  };
  const submitConf = () => {
    if (!conf) return;
    const ok = addConfirmation({ poNumber: conf.po, qty: Number(conf.qty), prodDate: conf.date || null, machineNo: conf.machine ? Number(conf.machine) : null, note: conf.note });
    if (ok) setConf({ ...conf, qty: "", note: "" });
  };
  const previewGauge = form ? gaugeOf(barGaugeFromDescription(form.description)) : "";

  return <>
    <Title title="Order Management" subtitle="Every order of the open monthly plan with its KO (legacy order), machine and produced quantity. Update machine numbers in bulk or load the PO to KO mapping from Excel on the tabs below."
      action={canEditOrders ? <button className="pl-btn primary" onClick={() => setForm({ mode: "add", po: "", newPo: "", material: "", description: "", qty: "" })}><Plus size={15} />Add order</button> : undefined} />
    <PlanHeader />
    <div className="pl-kpis">
      <Kpi label="Orders" value={n0(orders.length)} /><Kpi label="Completed" value={n0(t.done)} tone="good" /><Kpi label="In progress" value={n0(t.prog)} />
      <Kpi label="Not started" value={n0(t.none)} /><Kpi label="Unallocated" value={n0(t.un)} tone={t.un ? "bad" : "good"} />
    </div>
    <ChangeBar />
    <div className="pl-tabs">
      <button className={`pl-tab ${tab === "orders" ? "active" : ""}`} onClick={() => setTab("orders")}>Orders</button>
      <button className={`pl-tab ${tab === "alloc" ? "active" : ""}`} onClick={() => setTab("alloc")}>Machine allocation upload (Excel)</button>
      <button className={`pl-tab ${tab === "poko" ? "active" : ""}`} onClick={() => setTab("poko")}>PO to KO mapping (Excel)</button>
    </div>
    {tab === "alloc" && <div className="pl-card"><AllocUploadPanel doc={doc} comp={comp} /></div>}
    {tab === "poko" && <div className="pl-card"><PoKoPanel doc={doc} /></div>}
    {tab === "orders" && <>
    <div className="pl-toolbar">
      <div style={{ position: "relative" }}><Search size={14} style={{ position: "absolute", left: 9, top: 11, color: "#78857f" }} /><input className="pl-input" style={{ paddingLeft: 28, width: 250 }} placeholder="Search PO, KO, material or description" value={q} onChange={e => setQ(e.target.value)} /></div>
      <select className="pl-select" value={status} onChange={e => setStatus(e.target.value)}><option value="all">All statuses</option><option>Not started</option><option>In progress</option><option>Completed</option><option>UNALLOCATED</option></select>
      <select className="pl-select" value={gauge} onChange={e => setGauge(e.target.value)}><option value="all">All gauges</option>{Array.from(new Set(orders.map(o => o.gauge).filter(Boolean))).sort().map(g => <option key={g}>{g}</option>)}</select>
      <select className="pl-select" value={source} onChange={e => setSource(e.target.value)}><option value="all">Excel + manual</option><option value="upload">From Excel</option><option value="manual">Typed manually</option></select>
      <span className="grow" /><span style={{ fontSize: 12.5, color: "#6b7a75" }}>{rows.length} of {orders.length}</span>
    </div>
    <div className="pl-tablewrap">
      <table className="pl-table">
        <thead><tr><th>PO</th><th>KO (Legacy)</th><th>Material</th><th>Description</th><th>Gauge</th><th className="num">Order qty</th><th className="num">Produced</th><th className="num">Remaining</th><th>Progress</th><th>Status</th><th>Machine</th><th>Source</th><th>Actions</th></tr></thead>
        <tbody>{rows.map(r => {
          const p = r.qty ? Math.min(1, r.confirmedQty / r.qty) : 0;
          return <tr key={r.poNumber} className={r.state === "COMPLETED" ? "done" : r.lockedMachine !== null ? "manual" : ""}>
            <td><b>{r.poNumber}</b></td><td>{r.ko !== "" ? r.ko : <span style={{ color: "#a3aeaa" }}>-</span>}</td><td>{r.materialCode}</td>
            <td style={{ maxWidth: 300, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={r.description}>{r.description}</td>
            <td><GaugePill gauge={r.gauge} /></td><td className="num">{n0(r.qty)}</td><td className="num">{n0(r.confirmedQty)}</td><td className="num">{n0(r.remainingQty)}</td>
            <td style={{ minWidth: 120 }}><div style={{ display: "flex", gap: 6, alignItems: "center" }}><div style={{ flex: 1 }}><Meter value={p} /></div>{pct(p, 0)}</div></td>
            <td><StatusPill status={r.status} />{r.flags && <div style={{ fontSize: 11, color: "#b91c1c" }}>{r.flags}</div>}</td>
            <td><MachineSelect doc={doc} order={r} disabled={!canChangeMachines} onPick={m => changeMachine(r.poNumber, m, false)} /></td>
            <td><span className={`pl-pill ${sourceBy.get(r.poNumber) === "manual" ? "violet" : "grey"}`}>{sourceBy.get(r.poNumber) === "manual" ? "manual" : "excel"}</span></td>
            <td style={{ whiteSpace: "nowrap" }}>
              <button className="pl-btn small" disabled={!canChangeMachines} title="Confirm / update production" onClick={() => setConf({ po: r.poNumber, qty: "", date: new Date().toISOString().slice(0, 10), machine: r.machineNo !== null ? String(r.machineNo) : "", note: "" })}>Production</button>{" "}
              {canEditOrders && <><button className="pl-btn small" title="Edit order" onClick={() => setForm({ mode: "edit", po: r.poNumber, newPo: r.poNumber, material: r.materialCode, description: r.description, qty: String(r.qty ?? "") })}><Edit3 size={13} /></button>{" "}
                <button className="pl-btn small danger" title="Delete order" onClick={() => { if (window.confirm(`Delete PO ${r.poNumber} from this plan? Its manual production confirmations are deleted too.`)) deleteOrder(r.poNumber); }}><Trash2 size={13} /></button></>}
            </td>
          </tr>;
        })}
        {rows.length === 0 && <tr><td colSpan={13} style={{ textAlign: "center", padding: 28, color: "#78857f" }}>No orders match the filters.</td></tr>}</tbody>
      </table>
    </div>
    {busy && <p style={{ fontSize: 12.5, color: "#6b7a75" }}>Working with the database...</p>}
    </>}

    {form && <Modal title={form.mode === "add" ? "Add order" : `Edit PO ${form.po}`} onClose={() => setForm(null)}>
      <div className="pl-grid pl-g2" style={{ gap: 12 }}>
        <div><label className="pl-label-f">PO number</label><input className="pl-input" style={{ width: "100%" }} value={form.newPo} onChange={e => setForm({ ...form, newPo: e.target.value })} /></div>
        <div><label className="pl-label-f">Material code</label><input className="pl-input" style={{ width: "100%" }} value={form.material} onChange={e => setForm({ ...form, material: e.target.value })} /></div>
      </div>
      <label className="pl-label-f" style={{ marginTop: 12 }}>Description <small>(must contain the bar &amp; gauge, e.g. "10001 0 0 2BAR 28G ...")</small></label>
      <input className="pl-input" style={{ width: "100%" }} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
      <div style={{ fontSize: 12, margin: "6px 0 12px", color: previewGauge ? "#065f46" : "#b45309" }}>{previewGauge ? `Gauge found: ${previewGauge}` : "No gauge found yet - the order would be UNALLOCATED."}</div>
      <label className="pl-label-f">Order quantity (m)</label><input className="pl-input" type="number" min={0} value={form.qty} onChange={e => setForm({ ...form, qty: e.target.value })} />
      <div className="pl-toolbar" style={{ marginTop: 16 }}><button className="pl-btn primary" onClick={submitForm}>{form.mode === "add" ? "Add order" : "Apply changes"}</button><button className="pl-btn" onClick={() => setForm(null)}>Cancel</button></div>
      <p style={{ fontSize: 12, color: "#78857f" }}>Changes are saved to the database when you press "Save changes".</p>
    </Modal>}

    {conf && confOrder && <Modal title={`Production - PO ${conf.po}`} onClose={() => setConf(null)}>
      <div className="pl-kpis" style={{ gridTemplateColumns: "repeat(3,1fr)", marginBottom: 10 }}>
        <Kpi label="Order qty" value={`${n0(confOrder.qty)} m`} /><Kpi label="Produced" value={`${n0(confOrder.confirmedQty)} m`} tone="good" /><Kpi label="Remaining" value={`${n0(confOrder.remainingQty)} m`} />
      </div>
      <p style={{ fontSize: 12.5, color: "#5d6d68" }}>From the uploaded production sheet: <b>{n0(uploadedBy.get(conf.po) ?? 0)} m</b>. Manual confirmations below are added to it. Status is recalculated at once ({pct(confOrder.qty ? Math.min(1, confOrder.confirmedQty / confOrder.qty) : 0, 0)} complete).</p>
      <div className="pl-grid pl-g2" style={{ gap: 10 }}>
        <div><label className="pl-label-f">Produced quantity (m)</label><input className="pl-input" style={{ width: "100%" }} type="number" min={0} value={conf.qty} onChange={e => setConf({ ...conf, qty: e.target.value })} /></div>
        <div><label className="pl-label-f">Production date</label><input className="pl-input" style={{ width: "100%" }} type="date" value={conf.date} onChange={e => setConf({ ...conf, date: e.target.value })} /></div>
        <div><label className="pl-label-f">Machine</label><select className="pl-select" style={{ width: "100%" }} value={conf.machine} onChange={e => setConf({ ...conf, machine: e.target.value })}><option value="">-</option>{doc.machines.filter(m => m.gauge === confOrder.gauge).map(m => <option key={m.machineNo} value={m.machineNo}>{m.machineNo}</option>)}</select></div>
        <div><label className="pl-label-f">Note</label><input className="pl-input" style={{ width: "100%" }} value={conf.note} onChange={e => setConf({ ...conf, note: e.target.value })} /></div>
      </div>
      <div className="pl-toolbar" style={{ marginTop: 12 }}><button className="pl-btn primary" disabled={!conf.qty} onClick={submitConf}>Add confirmation</button><button className="pl-btn" onClick={() => setConf(null)}>Close</button></div>
      <h4 style={{ margin: "14px 0 4px" }}>Manual confirmations</h4>
      {manualConfs.length === 0 && <div style={{ fontSize: 12.5, color: "#78857f" }}>None yet.</div>}
      {manualConfs.map(m => <div key={m.id} className="pl-issue" style={{ alignItems: "center" }}><b style={{ width: 90 }}>{n0(m.qty)} m</b><span style={{ flex: 1 }}>{m.prodDate ?? "no date"} {m.machineNo ? `- machine ${m.machineNo}` : ""} {m.note && `- ${m.note}`}</span><button className="pl-btn small danger" onClick={() => removeConfirmation(m.id)}><Trash2 size={13} /></button></div>)}
    </Modal>}
  </>;
}
