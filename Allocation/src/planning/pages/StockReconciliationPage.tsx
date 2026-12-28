import { useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowLeft, Download, FolderOpen, Printer, Plus, Save, Search, Trash2, Upload, FileSpreadsheet, Tag, CheckCircle2, AlertTriangle, RefreshCw } from "lucide-react";
import {
  DEFAULT_MANUAL_LOT_MAP,
  exportReconciliationExcel,
  parseReconciliationFile,
  runReconciliation,
} from "../../lib/reconciliation/engine";
import type {
  ApmStockRow,
  ManualLotMapRow,
  MatchedRow,
  RefStockRow,
  SapStockRow,
} from "../../lib/reconciliation/engine";
import {
  clearReconStock,
  deleteReconArchiveSnapshot,
  listReconSnapshots,
  loadReconArchiveSnapshot,
  loadReconData,
  removeManualMapRow,
  saveReconArchiveSnapshot,
  saveReconSnapshot,
  upsertManualMapRow,
} from "../../lib/reconciliation/db";
import type { ReconSnapshotMeta } from "../../lib/reconciliation/db";
import { usePlan } from "../PlanContext";
import { Kpi, Title, n0 } from "../ui";

const fmt2 = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v)
    ? "-"
    : v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmt3 = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v)
    ? "-"
    : v.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });

type Tab = "master" | "combined" | "unmatched_apm" | "unmatched_sap" | "label" | "total_print" | "archives";

const rowKeyOf = (r: MatchedRow) => `${r.sl}__${r.apmLot}__${r.location}__${r.invoice}`;

export default function StockReconciliationPage({ canFullAccess }: { canFullAccess?: boolean } = {}) {
  const { who, role } = usePlan();
  const isLabelOnly = typeof canFullAccess === "boolean" ? !canFullAccess : role === "user";
  const [apm, setApm] = useState<ApmStockRow[]>([]);
  const [sap, setSap] = useState<SapStockRow[]>([]);
  const [refRows, setRefRows] = useState<RefStockRow[]>([]);
  const [manualMap, setManualMap] = useState<ManualLotMapRow[]>(DEFAULT_MANUAL_LOT_MAP);
  const [source, setSource] = useState<"supabase" | "local">("local");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const [tab, setTab] = useState<Tab>(() => (isLabelOnly ? "label" : "master"));
  useEffect(() => {
    if (isLabelOnly && tab !== "label") setTab("label");
  }, [isLabelOnly, tab]);
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [printMode, setPrintMode] = useState<"none" | "label" | "total">("none");
  const [selectedRowKey, setSelectedRowKey] = useState<string>("");
  const [newMap, setNewMap] = useState<ManualLotMapRow>({ apmLot: "", sapBatch: "", sapMaterialCode: "", note: "" });
  const [labelDisplay, setLabelDisplay] = useState<"avg" | "apm" | "both">("avg");
  const [showConeFormula, setShowConeFormula] = useState(true);
  const [labelSearch, setLabelSearch] = useState<string>("");
  const [snapshots, setSnapshots] = useState<ReconSnapshotMeta[]>([]);
  const [snapType, setSnapType] = useState<"monthly" | "yearly">("monthly");
  const [snapMonth, setSnapMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [snapYear, setSnapYear] = useState<string>(() => String(new Date().getFullYear()));
  const [snapLabel, setSnapLabel] = useState<string>("");
  const [snapFilter, setSnapFilter] = useState<"all" | "monthly" | "yearly">("all");

  const fullFileRef = useRef<HTMLInputElement | null>(null);
  const apmFileRef = useRef<HTMLInputElement | null>(null);
  const sapFileRef = useRef<HTMLInputElement | null>(null);
  const refFileRef = useRef<HTMLInputElement | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const [data, snaps] = await Promise.all([loadReconData(), listReconSnapshots()]);
      setApm(data.apm);
      setSap(data.sap);
      setRefRows(data.ref);
      setManualMap(data.manualMap.length ? data.manualMap : DEFAULT_MANUAL_LOT_MAP);
      setSource(data.source);
      setSnapshots(snaps);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const result = useMemo(
    () => runReconciliation(apm, sap, refRows, manualMap),
    [apm, sap, refRows, manualMap]
  );

  const filteredMaster = useMemo(() => {
    const term = q.trim().toLowerCase();
    return result.matched.filter(r => {
      if (statusFilter === "ok" && r.status !== "MATCHED - OK") return false;
      if (statusFilter === "wip" && r.status !== "MATCHED - OK (WIP+YARN)") return false;
      if (statusFilter === "diff" && r.status !== "CHECK QTY DIFF") return false;
      if (statusFilter === "p0" && r.matchMethod !== "P0: Manual Lot Map") return false;
      if (statusFilter === "multi" && r.status !== "MULTI-BATCH - VERIFY") return false;
      if (statusFilter === "unmatched" && r.status !== "UNMATCHED - VERIFY") return false;
      if (!term) return true;
      return [
        r.apmLot, r.invoice, r.sapBatch, r.sapMaterialCode, r.sapMaterialDesc,
        r.yarnId, r.yarnName, r.supplierLot, r.supplierName, r.location,
        r.status, r.matchMethod, r.suitability, r.fabricCategory,
      ].some(v => String(v ?? "").toLowerCase().includes(term));
    });
  }, [result.matched, q, statusFilter]);

  const labelOptions = useMemo(() => {
    const term = labelSearch.trim().toLowerCase();
    if (!term) return result.matched;
    return result.matched.filter(r =>
      [
        r.apmLot, r.invoice, r.sapBatch, r.sapMaterialCode, r.sapMaterialDesc,
        r.yarnId, r.yarnName, r.supplierLot, r.supplierName, r.location,
        r.suitability, r.fabricCategory,
      ].some(v => String(v ?? "").toLowerCase().includes(term))
    );
  }, [result.matched, labelSearch]);

  const activeLabelRow: MatchedRow | null = useMemo(() => {
    if (!labelOptions.length) return null;
    if (selectedRowKey) {
      const hit = labelOptions.find(r => rowKeyOf(r) === selectedRowKey);
      if (hit) return hit;
    }
    return labelOptions[0] ?? null;
  }, [labelOptions, selectedRowKey]);

  const siblingLotRows: MatchedRow[] = useMemo(() => {
    if (!activeLabelRow) return [];
    const lot = String(activeLabelRow.apmLot ?? "").trim();
    const batch = String(activeLabelRow.sapBatch ?? "").trim();
    return result.matched.filter(r =>
      (lot && String(r.apmLot ?? "").trim() === lot) ||
      (batch && String(r.sapBatch ?? "").trim() === batch)
    );
  }, [result.matched, activeLabelRow]);

  const handleUpload = async (file: File, forceKind?: "apm" | "sap" | "ref") => {
    setBusy(true);
    setNotice(null);
    try {
      const parsed = await parseReconciliationFile(file, forceKind);
      if (!parsed.apm && !parsed.sap && !parsed.ref && !parsed.manualMap) {
        setNotice({ kind: "error", text: `Could not detect APM, SAP, or Reference columns in "${file.name}".` });
        return;
      }
      const nextApm = parsed.apm ?? apm;
      const nextSap = parsed.sap ?? sap;
      const nextRef = parsed.ref ?? refRows;
      const nextMap = parsed.manualMap && parsed.manualMap.length > 0 ? parsed.manualMap : manualMap;

      setApm(nextApm);
      setSap(nextSap);
      setRefRows(nextRef);
      setManualMap(nextMap);

      const savedTo = await saveReconSnapshot(
        forceKind ?? "template",
        file.name,
        who || "user",
        { apm: parsed.apm, sap: parsed.sap, ref: parsed.ref, manualMap: parsed.manualMap }
      );
      setSource(savedTo);
      setNotice({
        kind: "success",
        text: `Imported ${parsed.detected.join(" · ")} from ${file.name} (saved to ${savedTo === "supabase" ? "Supabase database" : "browser storage — run migration 005 to enable cloud sync"}).`,
      });
    } catch (e) {
      setNotice({ kind: "error", text: `Upload failed: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const handleAddMap = async () => {
    if (!newMap.apmLot.trim() || !newMap.sapBatch.trim() || !newMap.sapMaterialCode.trim()) {
      setNotice({ kind: "error", text: "APM Lot, SAP Batch, and SAP Material Code are all required." });
      return;
    }
    const next = await upsertManualMapRow(
      {
        apmLot: newMap.apmLot.trim(),
        sapBatch: newMap.sapBatch.trim().toUpperCase(),
        sapMaterialCode: newMap.sapMaterialCode.trim().toUpperCase(),
        note: newMap.note.trim(),
      },
      who || "user",
      manualMap
    );
    setManualMap(next);
    setNewMap({ apmLot: "", sapBatch: "", sapMaterialCode: "", note: "" });
    setNotice({ kind: "success", text: `Saved manual lot override for APM Lot ${newMap.apmLot.trim()}.` });
  };

  const handleDeleteMap = async (apmLot: string) => {
    const next = await removeManualMapRow(apmLot, manualMap);
    setManualMap(next);
    setNotice({ kind: "info", text: `Removed manual override for APM Lot ${apmLot}.` });
  };

  const handleClearData = async () => {
    if (!window.confirm("Clear ALL imported APM, SAP, and Reference stock data from the screen AND the Supabase database?\n\n(Your P0 combined-lot rules and saved Monthly / Yearly snapshots will be kept safe.)")) return;
    setBusy(true);
    setNotice(null);
    try {
      const target = await clearReconStock(false);
      setApm([]);
      setSap([]);
      setRefRows([]);
      setSelectedRowKey("");
      setNotice({
        kind: "success",
        text: `Cleared all imported APM, SAP, and Reference stock data (${target === "supabase" ? "deleted from Supabase database & browser" : "cleared from browser storage"}). Ready to upload new data.`,
      });
    } catch (e) {
      setNotice({ kind: "error", text: `Could not clear database: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSnapshot = async () => {
    if (apm.length === 0 && sap.length === 0) {
      setNotice({ kind: "error", text: "Upload stock data first before saving a snapshot." });
      return;
    }
    const periodKey = snapType === "monthly" ? snapMonth.trim() : snapYear.trim();
    if (!periodKey) {
      setNotice({ kind: "error", text: `Please choose a valid ${snapType === "monthly" ? "month" : "year"}.` });
      return;
    }
    const defaultLabel = snapType === "monthly"
      ? new Date(`${periodKey}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
      : `Year ${periodKey}`;
    setBusy(true);
    try {
      const savedTo = await saveReconArchiveSnapshot({
        periodType: snapType,
        periodKey,
        label: snapLabel.trim() || defaultLabel,
        apmRows: s.totalApmRows,
        sapRows: s.totalSapRows,
        totalApmKg: s.totalApmKg,
        totalSapKg: s.totalSapKg,
        netVarianceKg: s.netVarianceKg,
        avgKgPerCone: s.weightedAvgKgPerCone,
        savedBy: who || "user",
        payload: { apm, sap, ref: refRows, manualMap },
      });
      setSnapshots(await listReconSnapshots());
      setSnapLabel("");
      setNotice({
        kind: "success",
        text: `Saved ${snapType} snapshot "${snapLabel.trim() || defaultLabel}" (${periodKey}) to ${savedTo === "supabase" ? "Supabase database" : "browser storage — run migration 006 for cloud sync"}.`,
      });
    } catch (e) {
      setNotice({ kind: "error", text: `Snapshot save failed: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const handleLoadSnapshot = async (meta: ReconSnapshotMeta) => {
    setBusy(true);
    try {
      const payload = await loadReconArchiveSnapshot(meta.id);
      if (!payload) {
        setNotice({ kind: "error", text: `Could not load snapshot "${meta.label}".` });
        return;
      }
      setApm(payload.apm);
      setSap(payload.sap);
      setRefRows(payload.ref);
      setManualMap(payload.manualMap.length ? payload.manualMap : DEFAULT_MANUAL_LOT_MAP);
      setSelectedRowKey("");
      setTab("master");
      setNotice({ kind: "success", text: `Loaded ${meta.periodType} snapshot "${meta.label}" (${meta.periodKey}) into view.` });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSnapshot = async (meta: ReconSnapshotMeta) => {
    if (!window.confirm(`Delete saved ${meta.periodType} snapshot "${meta.label}" (${meta.periodKey})?`)) return;
    await deleteReconArchiveSnapshot(meta.id);
    setSnapshots(prev => prev.filter(x => x.id !== meta.id));
    setNotice({ kind: "info", text: `Deleted snapshot "${meta.label}".` });
  };

  const triggerPrint = (mode: "label" | "total", rowKey?: string) => {
    if (rowKey) setSelectedRowKey(rowKey);
    setPrintMode(mode);
    setTimeout(() => {
      window.print();
      setTimeout(() => setPrintMode("none"), 300);
    }, 80);
  };

  const s = result.summary;
  const printStamp = new Date().toLocaleString("en-GB", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true,
  });

  const statusPill = (st: MatchedRow["status"]) => {
    if (st === "MATCHED - OK") return <span className="pl-pill green">{st}</span>;
    if (st === "MATCHED - OK (WIP+YARN)") return <span className="pl-pill blue">{st}</span>;
    if (st === "CHECK QTY DIFF") return <span className="pl-pill amber">{st}</span>;
    return <span className="pl-pill red">{st}</span>;
  };

  return (
    <>
      <style>{`
        .sr-print-only { display: none; }
        .sr-tabs {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin-bottom: 14px;
        }
        .sr-tab {
          background: rgba(16, 40, 32, 0.72);
          color: #cbd5e1;
          border: 1px solid rgba(52, 211, 153, 0.28);
          border-radius: 8px;
          padding: 7px 14px;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        .sr-tab:hover {
          background: rgba(16, 185, 129, 0.16);
          color: #ffffff;
          border-color: rgba(52, 211, 153, 0.65);
        }
        .sr-tab.active {
          background: #10b981;
          color: #052e16;
          border-color: #34d399;
          font-weight: 700;
        }
        .sr-label-card {
          background: #ffffff !important;
          color: #000000 !important;
          border: 2px solid #000000;
          max-width: 780px;
          margin: 0 auto;
          font-family: Arial, Helvetica, sans-serif;
        }
        .sr-label-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 1.5px solid #000000;
          padding: 10px 14px;
        }
        .sr-label-wrap {
          max-width: 960px;
          margin: 0 auto;
          background: #ffffff !important;
          padding: 10px 14px 8px;
          border-radius: 4px;
          page-break-inside: avoid;
          break-inside: avoid;
        }
        .sr-label-wrap,
        .sr-label-wrap *,
        .sr-label-card,
        .sr-label-card * {
          color: #000000 !important;
          -webkit-text-fill-color: #000000 !important;
        }
        .sr-label-card {
          background: #ffffff !important;
          color: #000000 !important;
          border: 2px solid #000000 !important;
          width: 100%;
          font-family: Arial, Helvetica, sans-serif;
          box-sizing: border-box;
        }
        .sr-label-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 1.5px solid #000000;
          padding: 8px 16px;
        }
        .sr-label-body {
          padding: 14px 20px 10px;
          text-align: center;
        }
        .sr-label-lot { font-size: 48px; font-weight: 800; line-height: 1.05; letter-spacing: -0.5px; color: #000; }
        .sr-label-id { font-size: 32px; font-weight: 800; line-height: 1.15; margin-top: 2px; color: #000; }
        .sr-label-name { font-size: 26px; font-weight: 800; line-height: 1.18; margin: 8px 0 10px; color: #000; word-break: break-word; }
        .sr-label-sap-row {
          display: flex;
          justify-content: center;
          gap: 28px;
          flex-wrap: wrap;
          margin: 6px 0 10px;
          padding: 6px 12px;
          border-top: 1px dashed #333;
          border-bottom: 1px dashed #333;
          font-size: 22px;
          font-weight: 800;
          color: #000;
        }
        .sr-label-meta { font-size: 18px; line-height: 1.38; color: #000; }
        .sr-label-strong { font-size: 25px; font-weight: 800; line-height: 1.28; margin-top: 4px; color: #000; }
        .sr-label-comments { font-size: 16px; margin-top: 4px; color: #111; }
        .sr-label-bottom {
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          padding: 8px 16px 10px;
          font-size: 16px;
          line-height: 1.35;
          color: #000;
        }
        .sr-label-foot {
          display: flex;
          justify-content: space-between;
          padding: 5px 4px 0;
          font-size: 10.5px;
          font-style: italic;
          color: #222;
        }
        @media print {
          @page { size: A4 landscape; margin: 8mm; }
          html, body {
            background: #ffffff !important;
            color: #000000 !important;
            margin: 0 !important;
            padding: 0 !important;
            height: auto !important;
            overflow: visible !important;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          body * { visibility: hidden !important; }
          .sr-screen-only,
          header, nav, aside, footer,
          .topbar, .pl-topbar, .sidebar, .pl-sidebar,
          .app-header, .app-footer, .pl-footer, .pl-mobile-bar {
            display: none !important;
          }
          .sr-print-only, .sr-print-only * {
            visibility: visible !important;
          }
          .sr-print-only {
            display: block !important;
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            width: 100% !important;
            background: #ffffff !important;
            color: #000000 !important;
            padding: 0 !important;
            margin: 0 !important;
            z-index: 99999 !important;
            box-sizing: border-box !important;
          }
          .sr-print-only.sr-print-total {
            position: static !important;
          }
          .sr-label-wrap {
            max-width: none !important;
            width: 100% !important;
            height: 174mm !important;
            padding: 0 !important;
            margin: 0 !important;
            display: flex !important;
            flex-direction: column !important;
            justify-content: space-between !important;
            box-sizing: border-box !important;
            overflow: visible !important;
            page-break-inside: avoid !important;
            break-inside: avoid !important;
            page-break-after: avoid !important;
          }
          .sr-label-wrap .sr-label-card {
            flex: 1 1 auto !important;
            min-height: 0 !important;
            display: flex !important;
            flex-direction: column !important;
            justify-content: space-between !important;
            border: 2.5px solid #000000 !important;
          }
          .sr-label-wrap .sr-label-head { flex-shrink: 0 !important; padding: 10px 20px !important; }
          .sr-label-wrap .sr-label-head img { height: 42px !important; max-width: 260px !important; }
          .sr-label-wrap .sr-label-body {
            flex: 1 1 auto !important;
            min-height: 0 !important;
            display: flex !important;
            flex-direction: column !important;
            justify-content: center !important;
            padding: 8px 24px !important;
          }
          .sr-label-wrap .sr-label-lot { font-size: 56px !important; }
          .sr-label-wrap .sr-label-id { font-size: 36px !important; }
          .sr-label-wrap .sr-label-name { font-size: 28px !important; margin: 6px 0 8px !important; }
          .sr-label-wrap .sr-label-sap-row { font-size: 23px !important; padding: 8px 16px !important; margin: 6px 0 10px !important; }
          .sr-label-wrap .sr-label-meta { font-size: 19px !important; line-height: 1.38 !important; }
          .sr-label-wrap .sr-label-strong { font-size: 28px !important; margin-top: 6px !important; }
          .sr-label-wrap .sr-label-comments { font-size: 18px !important; margin-top: 4px !important; }
          .sr-label-wrap .sr-label-bottom { flex-shrink: 0 !important; font-size: 17px !important; padding: 8px 20px 10px !important; }
          .sr-label-wrap .sr-label-foot {
            flex-shrink: 0 !important;
            display: flex !important;
            justify-content: space-between !important;
            font-size: 12px !important;
            padding: 5px 2px 2px !important;
            color: #000000 !important;
          }
          .sr-print-table { width: 100%; border-collapse: collapse; font-size: 9px; color: #000; }
          .sr-print-table th, .sr-print-table td { border: 1px solid #333; padding: 4px 5px; text-align: left; }
          .sr-print-table th { background: #1f2937 !important; color: #fff !important; font-weight: 700; }
          .sr-print-table td.num, .sr-print-table th.num { text-align: right; }
          .sr-print-table tr:nth-child(even) td { background: #f3f4f6 !important; }
        }
      `}</style>

      {/* SCREEN VIEW */}
      <div className="sr-screen-only">
        <Title
          title={isLabelOnly ? "Yarn Lot Label Print" : "Yarn Stock & APM–SAP Reconciliation"}
          subtitle={isLabelOnly
            ? "Search any yarn lot by Lot, SAP Batch, Material, Invoice, ID, or Supplier and print its Avg KG/Cone label. (Read-only access)"
            : "Upload APM, SAP, and Reference stock sheets (or the v6 template). Automatically matches lots via P0–P4 priority, handles combined lots & WIP+YARN splits, and prints Avg KG/Cone labels & Total Stock reports."}
          action={
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="pl-btn small" onClick={() => void refresh()} disabled={loading || busy}>
                <RefreshCw size={14} /> Refresh
              </button>
              {!isLabelOnly && (
                <>
                  <button className="pl-btn small" onClick={() => void exportReconciliationExcel(result)} disabled={!result.matched.length}>
                    <Download size={14} /> Download Excel
                  </button>
                  <button className="pl-btn small" onClick={() => triggerPrint("total")} disabled={!result.matched.length}>
                    <Printer size={14} /> Print Total Stock
                  </button>
                </>
              )}
              <button className="pl-btn primary small" onClick={() => triggerPrint("label")} disabled={!activeLabelRow}>
                <Tag size={14} /> Print Avg KG/Cone
              </button>
            </div>
          }
        />

        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
          <span className={`pl-pill ${source === "supabase" ? "green" : "amber"}`}>
            Storage: {source === "supabase" ? "Supabase Cloud DB" : "Local Browser Preview"}
          </span>
          <span className="pl-pill grey">APM: {s.totalApmRows} rows ({s.uniqueApmLots} lots)</span>
          <span className="pl-pill grey">SAP: {s.totalSapRows} rows</span>
          <span className="pl-pill grey">REF: {s.totalRefRows} rows</span>
          {!isLabelOnly && <span className="pl-pill blue">P0 Combined Rules: {manualMap.length}</span>}
          {isLabelOnly && <span className="pl-pill blue">Read-only: Search &amp; Print Only</span>}
        </div>

        {notice && (
          <div className={`pl-notice ${notice.kind}`} style={{ marginBottom: 12 }}>
            {notice.kind === "success" ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            {notice.text}
          </div>
        )}

        {/* KPI Cards */}
        {!isLabelOnly && (
        <>
        <div className="pl-kpis" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", marginBottom: 16 }}>
          <Kpi label="Total APM Stock (KG)" value={fmt2(s.totalApmKg)} sub={`${n0(s.uniqueApmLots)} unique lots`} tone="good" />
          <Kpi label="Total SAP Stock (KG)" value={fmt2(s.totalSapKg)} sub={`${n0(s.totalSapRows)} active rows`} />
          <Kpi label="Net Variance (APM-SAP)" value={fmt2(s.netVarianceKg)} sub={`${s.qtyDiffOver1KgRows} rows > 1 KG diff`} tone={Math.abs(s.netVarianceKg) > 1000 ? "warn" : undefined} />
          <Kpi label="Weighted Avg KG/Cone" value={fmt3(s.weightedAvgKgPerCone)} sub={`${n0(s.totalEstCones)} est. cones`} />
          <Kpi label="Match Rate" value={`${(s.matchRate * 100).toFixed(1)}%`} sub={`P0-P2: ${s.matchedP0P1P2} · P3-P4: ${s.matchedP3P4}`} tone={s.flaggedUnmatchedOrMulti === 0 ? "good" : "warn"} />
          <Kpi label="Flagged / Unmatched" value={String(s.flaggedUnmatchedOrMulti)} sub={`${s.wipYarnSplitRows} WIP+YARN split rows`} tone={s.flaggedUnmatchedOrMulti > 0 ? "bad" : "good"} />
        </div>

        {/* Upload Strip */}
        <div className="pl-card" style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <div>
              <h3 style={{ margin: 0 }}>Stock Data Upload</h3>
              <p className="pl-sub-t" style={{ margin: "2px 0 0" }}>
                Upload the full <b>APM_SAP_Auto_Reconciliation_Formula_Template_v6.xlsx</b> in one click, or update APM / SAP / Reference individually.
              </p>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input ref={fullFileRef} type="file" accept=".xlsx,.xlsm,.xls" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void handleUpload(f); e.target.value = ""; }} />
              <input ref={apmFileRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void handleUpload(f, "apm"); e.target.value = ""; }} />
              <input ref={sapFileRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void handleUpload(f, "sap"); e.target.value = ""; }} />
              <input ref={refFileRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void handleUpload(f, "ref"); e.target.value = ""; }} />
              <button className="pl-btn primary small" disabled={busy} onClick={() => fullFileRef.current?.click()}><FileSpreadsheet size={14} /> Upload Full Template</button>
              <button className="pl-btn small" disabled={busy} onClick={() => apmFileRef.current?.click()}><Upload size={14} /> APM Stock</button>
              <button className="pl-btn small" disabled={busy} onClick={() => sapFileRef.current?.click()}><Upload size={14} /> SAP Stock</button>
              <button className="pl-btn small" disabled={busy} onClick={() => refFileRef.current?.click()}><Upload size={14} /> Reference Sheet</button>
              <button className="pl-btn danger small" disabled={busy || (apm.length === 0 && sap.length === 0 && refRows.length === 0)} onClick={() => void handleClearData()}><Trash2 size={14} /> Clear Data</button>
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="sr-tabs">
          <button type="button" className={`sr-tab ${tab === "master" ? "active" : ""}`} onClick={() => setTab("master")}>Matching Master ({result.matched.length})</button>
          <button type="button" className={`sr-tab ${tab === "combined" ? "active" : ""}`} onClick={() => setTab("combined")}>Combined Lots / P0 Map ({result.combinedBatches.length})</button>
          <button type="button" className={`sr-tab ${tab === "unmatched_apm" ? "active" : ""}`} onClick={() => setTab("unmatched_apm")}>Unmatched APM ({result.unmatchedApm.length})</button>
          <button type="button" className={`sr-tab ${tab === "unmatched_sap" ? "active" : ""}`} onClick={() => setTab("unmatched_sap")}>Unmatched SAP ({result.unmatchedSap.length})</button>
          <button type="button" className={`sr-tab ${tab === "label" ? "active" : ""}`} onClick={() => setTab("label")}>Avg KG/Cone Label</button>
          <button type="button" className={`sr-tab ${tab === "total_print" ? "active" : ""}`} onClick={() => setTab("total_print")}>Total Stock Report</button>
          <button type="button" className={`sr-tab ${tab === "archives" ? "active" : ""}`} onClick={() => setTab("archives")}><Archive size={13} style={{ marginRight: 5, verticalAlign: -2 }} />Monthly / Yearly ({snapshots.length})</button>
        </div>
        </>
        )}

        {/* TAB 1: MATCHING MASTER */}
        {tab === "master" && (
          <div className="pl-card">
            <div className="pl-toolbar" style={{ marginBottom: 12 }}>
              <div style={{ position: "relative", minWidth: 260, flex: 1 }}>
                <Search size={14} style={{ position: "absolute", left: 10, top: 10, color: "#78857f" }} />
                <input
                  className="pl-input"
                  style={{ width: "100%", paddingLeft: 32 }}
                  placeholder="Universal search: Lot, Invoice, SAP Batch, Material, Yarn ID, Supplier..."
                  value={q}
                  onChange={e => setQ(e.target.value)}
                />
              </div>
              <select className="pl-select" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                <option value="all">All statuses</option>
                <option value="ok">MATCHED - OK</option>
                <option value="wip">WIP+YARN Split</option>
                <option value="diff">CHECK QTY DIFF (&gt; 1 KG)</option>
                <option value="p0">P0 Combined Lots</option>
                <option value="multi">MULTI-BATCH - VERIFY</option>
                <option value="unmatched">UNMATCHED - VERIFY</option>
              </select>
              <span className="pl-pill grey">{filteredMaster.length} of {result.matched.length}</span>
            </div>
            <div className="pl-tablewrap" style={{ maxHeight: 540 }}>
              <table className="pl-table">
                <thead>
                  <tr>
                    <th>SL</th><th>APM Lot</th><th>Invoice</th><th>SAP Batch</th><th>Material</th>
                    <th>Description</th><th>YID</th><th>Loc</th>
                    <th className="num">APM (KG)</th><th className="num">Cones</th><th className="num">KG/Cone</th>
                    <th className="num">SAP (KG)</th><th className="num">Diff (KG)</th>
                    <th>Method</th><th>Status</th><th>Label</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMaster.map(r => (
                    <tr key={`${r.sl}-${r.apmLot}-${r.location}`}>
                      <td>{r.sl}</td>
                      <td><b>{r.apmLot}</b></td>
                      <td>{r.invoice}</td>
                      <td><b>{r.sapBatch}</b></td>
                      <td>{r.sapMaterialCode}</td>
                      <td style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.sapMaterialDesc}>{r.sapMaterialDesc}</td>
                      <td>{r.yarnId}</td>
                      <td>{r.location}</td>
                      <td className="num">{fmt2(r.apmStockKg)}</td>
                      <td className="num">{n0(r.estNoEnds)}</td>
                      <td className="num"><b>{fmt3(r.kgPerCone)}</b></td>
                      <td className="num">{fmt2(r.sapStockKg)}</td>
                      <td className="num" style={{ color: r.diffKg !== null && Math.abs(r.diffKg) > 1 ? "#f59e0b" : "#10b981" }}>{fmt2(r.diffKg)}</td>
                      <td><span className="pl-pill grey" style={{ fontSize: 10.5 }}>{r.matchMethod}</span></td>
                      <td>{statusPill(r.status)}</td>
                      <td>
                        <button className="pl-btn small" title="Preview / Print Lot Label" onClick={() => { setSelectedRowKey(rowKeyOf(r)); setTab("label"); }}>
                          <Tag size={12} /> Label
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filteredMaster.length === 0 && (
                    <tr>
                      <td colSpan={16} style={{ textAlign: "center", padding: 28, color: "#78857f" }}>
                        {result.matched.length === 0 ? "Upload APM_SAP_Auto_Reconciliation_Formula_Template_v6.xlsx above to start." : "No records match your search."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: COMBINED LOTS / P0 MANUAL MAP */}
        {tab === "combined" && (
          <div className="pl-card">
            <h3>Combined Lot-to-Batch Reconciliation (Priority 0)</h3>
            <p className="pl-sub-t">Multiple APM lots mapped to a single SAP Batch are summed automatically before checking variance against SAP stock.</p>
            <div className="pl-tablewrap" style={{ marginBottom: 18 }}>
              <table className="pl-table">
                <thead>
                  <tr><th>SAP Batch</th><th>Material</th><th>Invoice</th><th>Combined APM Lots</th><th className="num">Combined APM (KG)</th><th className="num">SAP Stock (KG)</th><th className="num">Variance (KG)</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {result.combinedBatches.map(b => (
                    <tr key={b.sapBatch}>
                      <td><b>{b.sapBatch}</b></td>
                      <td>{b.sapMaterialCode}</td>
                      <td>{b.invoices}</td>
                      <td><b>{b.apmLots.join(" + ")}</b></td>
                      <td className="num">{fmt2(b.combinedApmKg)}</td>
                      <td className="num">{fmt2(b.sapStockKg)}</td>
                      <td className="num">{fmt2(b.varianceKg)}</td>
                      <td><span className={`pl-pill ${b.status === "RECONCILED" ? "green" : "amber"}`}>{b.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3>Manual Lot-to-Batch Override Map</h3>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, marginBottom: 12 }}>
              <input className="pl-input" placeholder="APM Lot (e.g. 4297)" value={newMap.apmLot} onChange={e => setNewMap({ ...newMap, apmLot: e.target.value })} />
              <input className="pl-input" placeholder="SAP Batch (e.g. M501312140)" value={newMap.sapBatch} onChange={e => setNewMap({ ...newMap, sapBatch: e.target.value })} />
              <input className="pl-input" placeholder="Material (e.g. YA0002506)" value={newMap.sapMaterialCode} onChange={e => setNewMap({ ...newMap, sapMaterialCode: e.target.value })} />
              <input className="pl-input" placeholder="Note / reason" value={newMap.note} onChange={e => setNewMap({ ...newMap, note: e.target.value })} />
              <button className="pl-btn primary small" onClick={() => void handleAddMap()}><Plus size={14} /> Add Override</button>
            </div>
            <div className="pl-tablewrap">
              <table className="pl-table">
                <thead><tr><th>APM Lot</th><th>SAP Batch</th><th>Material Code</th><th>Note / Reason</th><th>Action</th></tr></thead>
                <tbody>
                  {manualMap.map(m => (
                    <tr key={m.apmLot}>
                      <td><b>{m.apmLot}</b></td>
                      <td>{m.sapBatch}</td>
                      <td>{m.sapMaterialCode}</td>
                      <td style={{ fontSize: 12 }}>{m.note}</td>
                      <td><button className="pl-btn small danger" onClick={() => void handleDeleteMap(m.apmLot)}><Trash2 size={12} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: UNMATCHED APM */}
        {tab === "unmatched_apm" && (
          <div className="pl-card">
            <h3>Unmatched / Multi-Batch APM Stock</h3>
            <div className="pl-tablewrap">
              <table className="pl-table">
                <thead><tr><th>APM Lot</th><th>Invoice</th><th>Yarn ID</th><th>Location</th><th className="num">APM (KG)</th><th className="num">Est Cones</th><th>Status</th></tr></thead>
                <tbody>
                  {result.unmatchedApm.map(r => (
                    <tr key={`${r.sl}-${r.apmLot}`}>
                      <td><b>{r.apmLot}</b></td><td>{r.invoice}</td><td>{r.yarnId}</td><td>{r.location}</td>
                      <td className="num">{fmt2(r.apmStockKg)}</td><td className="num">{n0(r.estNoEnds)}</td><td>{statusPill(r.status)}</td>
                    </tr>
                  ))}
                  {result.unmatchedApm.length === 0 && <tr><td colSpan={7} style={{ textAlign: "center", padding: 24, color: "#10b981" }}>0 Unmatched APM Rows — All active APM lots are matched.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: UNMATCHED SAP */}
        {tab === "unmatched_sap" && (
          <div className="pl-card">
            <h3>Unmatched SAP Stock</h3>
            <div className="pl-tablewrap">
              <table className="pl-table">
                <thead><tr><th>Material Code</th><th>Description</th><th>SAP Batch</th><th>Legacy / Invoice</th><th>Warp Lot</th><th className="num">SAP Stock (KG)</th></tr></thead>
                <tbody>
                  {result.unmatchedSap.map((r, i) => (
                    <tr key={`${r.materialCode}-${r.batch}-${i}`}>
                      <td>{r.materialCode}</td><td>{r.materialDesc}</td><td><b>{r.batch}</b></td><td>{r.legacyNo}</td><td>{r.warpLot}</td><td className="num">{fmt2(r.unresStock)}</td>
                    </tr>
                  ))}
                  {result.unmatchedSap.length === 0 && <tr><td colSpan={6} style={{ textAlign: "center", padding: 24, color: "#10b981" }}>0 Unmatched SAP Rows — All active SAP batches are matched.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 5: AVG KG/CONE PRINTABLE LOT LABEL */}
        {tab === "label" && (
          <div className="pl-card">
            <div className="pl-toolbar" style={{ marginBottom: 14 }}>
              {!isLabelOnly && (
                <button type="button" className="pl-btn small" onClick={() => setTab("master")}>
                  <ArrowLeft size={14} /> Back
                </button>
              )}
              <div style={{ position: "relative", minWidth: 230, flex: "1 1 230px", maxWidth: 340 }}>
                <Search size={14} style={{ position: "absolute", left: 10, top: 10, color: "#78857f" }} />
                <input
                  className="pl-input"
                  style={{ width: "100%", paddingLeft: 32, paddingRight: labelSearch ? 28 : 10 }}
                  placeholder="Type Lot, Batch, Material, Invoice, ID..."
                  value={labelSearch}
                  onChange={e => {
                    setLabelSearch(e.target.value);
                    const term = e.target.value.trim().toLowerCase();
                    if (term) {
                      const first = result.matched.find(r =>
                        [
                          r.apmLot, r.invoice, r.sapBatch, r.sapMaterialCode, r.sapMaterialDesc,
                          r.yarnId, r.yarnName, r.supplierLot, r.supplierName, r.location,
                        ].some(v => String(v ?? "").toLowerCase().includes(term))
                      );
                      if (first) setSelectedRowKey(rowKeyOf(first));
                    }
                  }}
                />
                {labelSearch && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setLabelSearch("")}
                    style={{ position: "absolute", right: 8, top: 6, background: "transparent", border: "none", color: "#94a3b8", cursor: "pointer", fontSize: 16, lineHeight: 1 }}
                  >
                    &times;
                  </button>
                )}
              </div>
              <select className="pl-select" value={activeLabelRow ? rowKeyOf(activeLabelRow) : ""} onChange={e => setSelectedRowKey(e.target.value)} style={{ minWidth: 260 }}>
                {labelOptions.map(r => (
                  <option key={rowKeyOf(r)} value={rowKeyOf(r)}>
                    Lot {r.apmLot} · ID {r.yarnId} · {r.sapBatch} · {r.invoice} ({r.location}) — {fmt2(r.apmStockKg)} KG
                  </option>
                ))}
                {labelOptions.length === 0 && <option value="">No matching lot</option>}
              </select>
              <span className="pl-pill grey">{labelOptions.length} / {result.matched.length}</span>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 12.5, color: "#94a3b8" }}>Show on label:</span>
                <button type="button" className={`pl-btn small ${labelDisplay === "avg" ? "primary" : ""}`} onClick={() => setLabelDisplay("avg")}>Avg KG/Cone</button>
                <button type="button" className={`pl-btn small ${labelDisplay === "apm" ? "primary" : ""}`} onClick={() => setLabelDisplay("apm")}>APM (KG)</button>
                <button type="button" className={`pl-btn small ${labelDisplay === "both" ? "primary" : ""}`} onClick={() => setLabelDisplay("both")}>Both</button>
              </div>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "#cbd5e1", cursor: "pointer", userSelect: "none" }}>
                <input
                  type="checkbox"
                  checked={showConeFormula}
                  onChange={e => setShowConeFormula(e.target.checked)}
                  style={{ width: 14, height: 14, cursor: "pointer" }}
                />
                Show cone × KG line
              </label>
              <span className="grow" />
              <button className="pl-btn primary small" onClick={() => triggerPrint("label")} disabled={!activeLabelRow}>
                <Printer size={14} /> Print Lot Label
              </button>
            </div>
            {activeLabelRow && siblingLotRows.length > 1 && (
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 12, padding: "8px 12px", borderRadius: 8, border: "1px solid rgba(56, 189, 248, 0.35)", background: "rgba(56, 189, 248, 0.08)" }}>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: "#bae6fd" }}>
                  This Lot / Batch has {siblingLotRows.length} entries — choose which one to print:
                </span>
                {siblingLotRows.map(r => {
                  const key = rowKeyOf(r);
                  const isActive = activeLabelRow ? rowKeyOf(activeLabelRow) === key : false;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`pl-btn small ${isActive ? "primary" : ""}`}
                      onClick={() => setSelectedRowKey(key)}
                    >
                      Lot {r.apmLot} · {r.location || "N/A"} ({fmt2(r.apmStockKg)} KG)
                    </button>
                  );
                })}
              </div>
            )}
            {activeLabelRow ? (
              <ApmLotLabelCard row={activeLabelRow} labelDisplay={labelDisplay} showConeFormula={showConeFormula} printStamp={printStamp} />
            ) : (
              <p style={{ color: "#78857f", textAlign: "center", padding: 24 }}>{isLabelOnly ? "No yarn stock data has been uploaded yet. Please contact an administrator." : "Upload APM stock data first to preview and print Lot Labels."}</p>
            )}
          </div>
        )}

        {/* TAB 6: TOTAL STOCK PRINTABLE REPORT */}
        {tab === "total_print" && (
          <div className="pl-card">
            <div className="pl-toolbar" style={{ marginBottom: 12 }}>
              <button type="button" className="pl-btn small" onClick={() => setTab("master")}>
                <ArrowLeft size={14} /> Back
              </button>
              <h3 style={{ margin: 0 }}>Printable Lot-Wise Total Stock Report</h3>
              <span className="grow" />
              <button className="pl-btn primary small" onClick={() => triggerPrint("total")} disabled={!result.matched.length}>
                <Printer size={14} /> Print A4 Landscape
              </button>
            </div>
            <div className="pl-tablewrap" style={{ maxHeight: 540 }}>
              <table className="pl-table">
                <thead>
                  <tr>
                    <th>SL</th><th>APM Lot</th><th>Invoice</th><th>SAP Batch</th><th>Material</th>
                    <th>Description</th><th>YID</th><th>Loc</th><th className="num">APM (KG)</th>
                    <th className="num">Est Cones</th><th className="num">KG/Cone</th><th className="num">SAP (KG)</th><th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {result.matched.map(r => (
                    <tr key={`tp-${r.sl}`}>
                      <td>{r.sl}</td><td><b>{r.apmLot}</b></td><td>{r.invoice}</td><td>{r.sapBatch}</td><td>{r.sapMaterialCode}</td>
                      <td>{r.sapMaterialDesc}</td><td>{r.yarnId}</td><td>{r.location}</td><td className="num">{fmt2(r.apmStockKg)}</td>
                      <td className="num">{n0(r.estNoEnds)}</td><td className="num">{fmt3(r.kgPerCone)}</td><td className="num">{fmt2(r.sapStockKg)}</td><td>{r.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 7: MONTHLY / YEARLY ARCHIVE SNAPSHOTS */}
        {tab === "archives" && (
          <div className="pl-card">
            <div className="pl-toolbar" style={{ marginBottom: 12 }}>
              <button type="button" className="pl-btn small" onClick={() => setTab("master")}>
                <ArrowLeft size={14} /> Back
              </button>
              <h3 style={{ margin: 0 }}>Save &amp; Browse Monthly / Yearly Snapshots</h3>
            </div>
            <p className="pl-sub-t" style={{ marginBottom: 14 }}>
              Save the current active reconciliation as a permanent <b>Monthly</b> or <b>Yearly</b> snapshot before clearing data for the next period.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10, marginBottom: 18 }}>
              <select className="pl-select" value={snapType} onChange={e => setSnapType(e.target.value as "monthly" | "yearly")}>
                <option value="monthly">Monthly Snapshot</option>
                <option value="yearly">Yearly Snapshot</option>
              </select>
              {snapType === "monthly" ? (
                <input className="pl-input" type="month" value={snapMonth} onChange={e => setSnapMonth(e.target.value)} />
              ) : (
                <input className="pl-input" type="number" min="2020" max="2100" value={snapYear} onChange={e => setSnapYear(e.target.value)} placeholder="Year (e.g. 2026)" />
              )}
              <input className="pl-input" placeholder="Optional label (e.g. Dec 2026 Final)" value={snapLabel} onChange={e => setSnapLabel(e.target.value)} />
              <button type="button" className="pl-btn primary small" disabled={busy || (apm.length === 0 && sap.length === 0)} onClick={() => void handleSaveSnapshot()}>
                <Save size={14} /> Save Snapshot
              </button>
            </div>

            <div className="pl-toolbar" style={{ marginBottom: 10 }}>
              <select className="pl-select" value={snapFilter} onChange={e => setSnapFilter(e.target.value as "all" | "monthly" | "yearly")}>
                <option value="all">All periods ({snapshots.length})</option>
                <option value="monthly">Monthly only ({snapshots.filter(x => x.periodType === "monthly").length})</option>
                <option value="yearly">Yearly only ({snapshots.filter(x => x.periodType === "yearly").length})</option>
              </select>
            </div>

            <div className="pl-tablewrap">
              <table className="pl-table">
                <thead>
                  <tr>
                    <th>Type</th><th>Period</th><th>Label</th>
                    <th className="num">APM (KG)</th><th className="num">SAP (KG)</th><th className="num">Variance</th>
                    <th className="num">Avg KG/Cone</th><th className="num">Rows</th><th>Saved</th><th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshots.filter(x => snapFilter === "all" || x.periodType === snapFilter).map(meta => (
                    <tr key={meta.id}>
                      <td><span className={`pl-pill ${meta.periodType === "yearly" ? "violet" : "blue"}`}>{meta.periodType}</span></td>
                      <td><b>{meta.periodKey}</b></td>
                      <td>{meta.label}</td>
                      <td className="num">{fmt2(meta.totalApmKg)}</td>
                      <td className="num">{fmt2(meta.totalSapKg)}</td>
                      <td className="num">{fmt2(meta.netVarianceKg)}</td>
                      <td className="num">{fmt3(meta.avgKgPerCone)}</td>
                      <td className="num">{meta.apmRows} / {meta.sapRows}</td>
                      <td style={{ whiteSpace: "nowrap", fontSize: 12 }}>{new Date(meta.savedAt).toLocaleDateString()}</td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <button type="button" className="pl-btn small" onClick={() => void handleLoadSnapshot(meta)}><FolderOpen size={12} /> Load</button>{" "}
                        <button type="button" className="pl-btn small danger" onClick={() => void handleDeleteSnapshot(meta)}><Trash2 size={12} /></button>
                      </td>
                    </tr>
                  ))}
                  {snapshots.filter(x => snapFilter === "all" || x.periodType === snapFilter).length === 0 && (
                    <tr><td colSpan={10} style={{ textAlign: "center", padding: 24, color: "#78857f" }}>No saved snapshots yet. Choose Monthly or Yearly above and click Save Snapshot.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* PRINT-ONLY ISOLATED VIEWS */}
      {printMode === "label" && activeLabelRow && (
        <div className="sr-print-only">
          <ApmLotLabelCard row={activeLabelRow} labelDisplay={labelDisplay} showConeFormula={showConeFormula} printStamp={printStamp} />
        </div>
      )}

      {printMode === "total" && (
        <div className="sr-print-only sr-print-total">
          <h2 style={{ margin: "0 0 2px", fontSize: 15 }}>KPP — KARNAPHULI POLYESTER PRODUCTS COMPANY LTD. (YOUNGONE)</h2>
          <p style={{ margin: "0 0 8px", fontSize: 10 }}>
            APM Lot-Wise Total Stock &amp; SAP Batch Mapping Report · Printed: {printStamp} · Total APM: <b>{fmt2(s.totalApmKg)} KG</b> · Total Cones: <b>{n0(s.totalEstCones)}</b> · Weighted Avg KG/Cone: <b>{fmt3(s.weightedAvgKgPerCone)}</b> · Total SAP: <b>{fmt2(s.totalSapKg)} KG</b>
          </p>
          <table className="sr-print-table">
            <thead>
              <tr>
                <th>SL</th><th>APM Lot</th><th>Invoice</th><th>SAP Batch</th><th>Material</th>
                <th>Material Description</th><th>YID</th><th>Loc</th>
                <th className="num">APM (KG)</th><th className="num">Ends</th>
                <th className="num">KG/Cone</th><th className="num">SAP (KG)</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {result.matched.map(r => (
                <tr key={`pr-${r.sl}`}>
                  <td>{r.sl}</td><td>{r.apmLot}</td><td>{r.invoice}</td><td>{r.sapBatch}</td><td>{r.sapMaterialCode}</td>
                  <td>{r.sapMaterialDesc}</td><td>{r.yarnId}</td><td>{r.location}</td>
                  <td className="num">{fmt2(r.apmStockKg)}</td><td className="num">{n0(r.estNoEnds)}</td>
                  <td className="num">{fmt3(r.kgPerCone)}</td><td className="num">{fmt2(r.sapStockKg)}</td><td>{r.status}</td>
                </tr>
              ))}
              <tr style={{ fontWeight: 700, background: "#e5e7eb" }}>
                <td colSpan={8}>TOTAL ({result.matched.length} rows)</td>
                <td className="num">{fmt2(s.totalApmKg)}</td>
                <td className="num">{n0(s.totalEstCones)}</td>
                <td className="num">{fmt3(s.weightedAvgKgPerCone)}</td>
                <td className="num">{fmt2(s.totalSapKg)}</td>
                <td>Net Diff: {fmt2(s.netVarianceKg)} KG</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const YOUNGONE_LOGO_DATA_URI = "data:image/png;base64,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";

function ApmLotLabelCard({ row, labelDisplay, showConeFormula, printStamp }: { row: MatchedRow; labelDisplay: "avg" | "apm" | "both"; showConeFormula: boolean; printStamp: string }) {
  const avgConeDisplay = row.kgPerCone.toFixed(3);
  const apmKgDisplay = fmt2(row.apmStockKg);
  return (
    <div className="sr-label-wrap">
      <div className="sr-label-card">
        <div className="sr-label-head">
          <div style={{ textAlign: "left" }}>
            <div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1 }}>KPP</div>
            <div style={{ fontSize: 12.5, fontWeight: 700 }}>KARNAPHULI POLYESTER PRODUCTS COMPANY LTD.</div>
          </div>
          <img
            src={YOUNGONE_LOGO_DATA_URI}
            alt="YOUNGONE"
            style={{ height: 34, width: "auto", maxWidth: 210, objectFit: "contain", display: "block" }}
          />
        </div>
        <div className="sr-label-body">
          <div className="sr-label-lot">Lot: {row.apmLot}</div>
          <div className="sr-label-id">ID: {row.yarnId}</div>
          <div className="sr-label-name">
            Name: {row.sapMaterialDesc && row.sapMaterialDesc !== "UNMATCHED" && row.sapMaterialDesc !== "MULTI-BATCH - VERIFY"
              ? row.sapMaterialDesc
              : row.yarnName}
          </div>
          <div className="sr-label-sap-row">
            <span>SAP Batch: {row.sapBatch || "UNMATCHED"}</span>
            <span>SAP Material: {row.sapMaterialCode || "UNMATCHED"}</span>
          </div>
          <div className="sr-label-meta">
            <div>Supplier Lot: {row.supplierLot || "-"}</div>
            <div>Shade: {row.shade} - {row.shadeName || "RAW"}</div>
            <div>Supplier : {row.supplierName || "-"}</div>
          </div>
          <div className="sr-label-strong">Invoice: {row.invoice || "-"}</div>
          {(labelDisplay === "avg" || labelDisplay === "both") && (
            <div className="sr-label-strong">Avg Cone KGs: {avgConeDisplay}</div>
          )}
          {(labelDisplay === "apm" || labelDisplay === "both") && (
            <div className="sr-label-strong">APM Stock (KG): {apmKgDisplay} KG</div>
          )}
          {showConeFormula && (
            <div className="sr-label-comments">{n0(row.estNoEnds)} CONE &times; {avgConeDisplay} KG = {apmKgDisplay} KG</div>
          )}
        </div>
        <div className="sr-label-bottom">
          <div>
            <div><b>Suitability:</b> {row.suitability || "Warp Knit"}</div>
            <div><b>Fabric Category:</b> {row.fabricCategory || "APPAREL"}</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div><b>Location:</b> {row.location || "-"}</div>
            <div>{row.createdDate || "-"}</div>
          </div>
        </div>
      </div>
      <div className="sr-label-foot">
        <span>Date: {printStamp}</span>
        <span style={{ fontStyle: "normal", fontWeight: 700, letterSpacing: 0.4 }}>DEVELOPED BY MD ASHIQ SHAHARIAR</span>
      </div>
    </div>
  );
}
