import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import type { Report, StockCategory } from "../types";

function fmt(n: number, d = 0): string {
  return Number.isFinite(n)
    ? n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })
    : "0";
}

function fmtSigned(n: number, d = 0): string {
  if (!Number.isFinite(n) || Math.abs(n) < 0.005) return "0";
  const sign = n > 0 ? "+" : "-";
  return `${sign}${fmt(Math.abs(n), d)}`;
}

function stockVal(r: Report, cat: StockCategory) {
  return r.stocks.find((s) => s.category === cat) ?? { category: cat, mtr: 0, kg: 0, rolls: 0 };
}

export function buildSapVsApmRows(r: Report) {
  const phys = stockVal(r, "Physical Greige");
  const sapG = stockVal(r, "SAP Greige");
  const glos = stockVal(r, "Glostom Greige");
  const glosSap = stockVal(r, "Glostom SAP");

  const items: Array<{ label: string; unit: string; apm: number; sap: number; decimals: number }> = [
    { label: "Monthly Production", unit: "MTR", apm: r.monthlyProductionMtr, sap: r.sapConfirmationMtr, decimals: 0 },
    { label: "Physical Greige vs SAP Greige", unit: "MTR", apm: phys.mtr, sap: sapG.mtr, decimals: 0 },
    { label: "Physical Greige vs SAP Greige", unit: "Rolls", apm: phys.rolls, sap: sapG.rolls, decimals: 0 },
    { label: "Glostom Greige vs Glostom SAP", unit: "MTR", apm: glos.mtr, sap: glosSap.mtr, decimals: 0 },
    { label: "Glostom Greige vs Glostom SAP", unit: "Rolls", apm: glos.rolls, sap: glosSap.rolls, decimals: 0 },
    { label: "Yarn Stock (APM vs SAP)", unit: "KG", apm: r.apmYarnKg, sap: r.sapYarnKg, decimals: 2 },
  ];

  return items.map((it) => {
    const diff = it.apm - it.sap;
    const pct = it.sap ? (diff / it.sap) * 100 : 0;
    const status = Math.abs(diff) < 0.01 ? "Matched" : diff > 0 ? "APM Higher" : "SAP Higher";
    return { ...it, diff, pct, status };
  });
}

export function downloadReportPdf(r: Report) {
  const doc = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4" });
  const darkChoc: [number, number, number] = [64, 55, 47];   // #40372F
  const taupe: [number, number, number] = [169, 149, 123];   // #A9957B
  const softIvory: [number, number, number] = [247, 244, 238]; // #F7F4EE
  const charcoal: [number, number, number] = [51, 51, 51];   // #333333

  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.setTextColor(...darkChoc);
  doc.text("WARP KNITTING DAILY PRODUCTION REPORT — SAP VS APM", 40, 42);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(...charcoal);
  doc.text(`Reporting Date: ${r.reportingDate}   |   Production Date: ${r.productionDate}   |   Status: ${r.status.toUpperCase()}`, 40, 60);

  // 1. Side-by-Side SAP vs APM Reconciliation
  const compRows = buildSapVsApmRows(r).map((row) => [
    row.label,
    row.unit,
    fmt(row.apm, row.decimals),
    fmt(row.sap, row.decimals),
    fmtSigned(row.diff, row.decimals),
    row.sap ? `${row.diff >= 0 ? "+" : ""}${row.pct.toFixed(1)}%` : "—",
    row.status,
  ]);

  autoTable(doc, {
    startY: 74,
    head: [["Side-by-Side Reconciliation", "Unit", "APM / Physical", "SAP", "Difference", "Var %", "Status"]],
    body: compRows,
    styles: { fontSize: 8.5, textColor: charcoal, cellPadding: 4.5 },
    headStyles: { fillColor: darkChoc, textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: softIvory },
    columnStyles: {
      2: { halign: "right" },
      3: { halign: "right" },
      4: { halign: "right", fontStyle: "bold" },
      5: { halign: "right" },
      6: { halign: "center" },
    },
  });

  // 2. Production KPIs (includes Monthly Achievement % based on Monthly Order vs Monthly Production APM)
  const monthlyAch = r.monthlyOrderMtr ? ((r.monthlyProductionMtr / r.monthlyOrderMtr) * 100).toFixed(1) : "0.0";
  const dailyAch = r.dailyTargetMtr ? ((r.dailyProductionMtr / r.dailyTargetMtr) * 100).toFixed(1) : "0.0";
  const colAch = r.columbiaTargetMtr ? ((r.columbiaMtr / r.columbiaTargetMtr) * 100).toFixed(1) : "0.0";
  const yAfterComp = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 14;

  autoTable(doc, {
    startY: yAfterComp,
    head: [["Production KPI", "Value", "Unit / Note"]],
    body: [
      ["Monthly Order", fmt(r.monthlyOrderMtr), "MTR"],
      ["Monthly Production (APM)", fmt(r.monthlyProductionMtr), "MTR"],
      ["Monthly Achievement %", `${monthlyAch}%`, "APM vs Monthly Order"],
      ["Monthly Production Weight", fmt(r.monthlyProductionKg, 2), "KG"],
      ["Monthly Production Rolls", fmt(r.monthlyProductionRolls), "Rolls"],
      ["SAP Confirmation", fmt(r.sapConfirmationMtr), "MTR"],
      ["Daily Production", fmt(r.dailyProductionMtr), "MTR"],
      ["Daily Production Weight", fmt(r.dailyProductionKg, 2), "KG"],
      ["Daily Production Rolls", fmt(r.dailyProductionRolls), "Rolls"],
      ["Daily Target", fmt(r.dailyTargetMtr), `MTR (${dailyAch}%)`],
      ["Columbia Production", fmt(r.columbiaMtr), "MTR"],
      ["Columbia Target", fmt(r.columbiaTargetMtr), `MTR (${colAch}%)`],
    ],
    styles: { fontSize: 8.5, textColor: charcoal, cellPadding: 4 },
    headStyles: { fillColor: taupe, textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: softIvory },
    columnStyles: { 1: { halign: "right" } },
  });

  // 3. Stock Summary (includes APM Yarn Stock & SAP Yarn Stock)
  const yAfterKpi = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 14;
  const stockBody = [
    ...r.stocks.map((s) => [s.category, fmt(s.mtr), fmt(s.kg, 2), fmt(s.rolls)]),
    ["APM Yarn Stock", "—", fmt(r.apmYarnKg, 2), "—"],
    ["SAP Yarn Stock", "—", fmt(r.sapYarnKg, 2), "—"],
  ];

  autoTable(doc, {
    startY: yAfterKpi,
    head: [["Stock Category", "MTR", "KG", "Rolls"]],
    body: stockBody,
    styles: { fontSize: 8.5, textColor: charcoal, cellPadding: 4 },
    headStyles: { fillColor: taupe, textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: softIvory },
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" } },
  });

  // 4. Resources (Manpower & Machines only) & Remarks
  const yAfterStock = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 14;
  autoTable(doc, {
    startY: yAfterStock,
    head: [["Resource", "Present / Value", "Required"]],
    body: [
      ["Total Manpower", fmt(r.totalPresent), fmt(r.totalRequired)],
      ["Shifting", fmt(r.shiftingPresent), fmt(r.shiftingRequired)],
      ["General", fmt(r.generalPresent), fmt(r.generalRequired)],
      ["Leave", fmt(r.leaveCount), "—"],
      ["Warping Machines", fmt(r.warpingMachines), "—"],
      ["Knitting Machines", fmt(r.knittingMachines), "—"],
    ],
    styles: { fontSize: 8.5, textColor: charcoal, cellPadding: 4 },
    headStyles: { fillColor: taupe, textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: softIvory },
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" } },
  });

  if (r.remarks.trim()) {
    const yAfterRes = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 14;
    autoTable(doc, {
      startY: yAfterRes,
      head: [["Remarks"]],
      body: [[r.remarks.trim()]],
      styles: { fontSize: 8.5, textColor: charcoal, cellPadding: 5 },
      headStyles: { fillColor: darkChoc, textColor: [255, 255, 255], fontStyle: "bold" },
    });
  }

  doc.save(`warp-knitting-sap-vs-apm-${r.reportingDate}.pdf`);
}
