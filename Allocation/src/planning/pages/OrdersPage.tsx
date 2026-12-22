import { useMemo, useState } from "react";
import { Download, Edit3, Plus, Printer, Search, Trash2 } from "lucide-react";
import ExcelJS from "exceljs";
import { usePlan } from "../PlanContext";
import { ChangeBar, GaugePill, Kpi, MachineSelect, Meter, Modal, PlanGate, PlanHeader, StatusPill, Title, n0, pct } from "../ui";
import { usePersistentState } from "../usePersistent";
import { AllocUploadPanel, PoKoPanel } from "../UploadPanels";
import { barGaugeFromDescription, gaugeOf } from "../../lib/planning/derive";
import { nextKoNumber, nextPoNumber } from "../../lib/planning/plan";
import type { Computed, PlanDoc } from "../../lib/planning/plan";
import type { OrderResult } from "../../lib/planning/types";

export default function OrdersPage() {
  return <PlanGate>{(doc, comp) => <Inner doc={doc} comp={comp} orders={comp.final.orders} rollsByPo={comp.rolls} />}</PlanGate>;
}

interface RollLite { poNumber: string; mtrs: number; rollId: string }

/* Minimalist "Premium Beige Corporate" palette for Excel exports */
const XL = {
  darkBrown: "FF40372F",
  taupe: "FFA9957B",
  warmBeige: "FFD8C3A5",
  lightBeige: "FFEAE0D5",
  softIvory: "FFF7F4EE",
  white: "FFFFFFFF",
  charcoal: "FF333333",
  muted: "FF6E655D",
  bronze: "FFB08D57",
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: XL.warmBeige } },
  left: { style: "thin", color: { argb: XL.warmBeige } },
  bottom: { style: "thin", color: { argb: XL.warmBeige } },
  right: { style: "thin", color: { argb: XL.warmBeige } },
};

/* Dedicated print stylesheet isolated from command-room.css dark theme */
const ORDER_PRINT_CSS = `
.om-print-sheet { display: none; }
@media print {
  @page { size: landscape; margin: 10mm; }
  html, body {
    background: #ffffff !important;
    color: #111111 !important;
    margin: 0 !important;
    padding: 0 !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  /* Hide dark UI chrome and screen-only interactive content */
  .pl-side,
  .pl-top,
  .pl-foot,
  .app-shell .sidebar,
  .app-shell .topbar,
  .om-screen-only {
    display: none !important;
  }
  .pl-shell,
  .pl-main,
  .pl-content,
  .app-shell,
  .main-area,
  .page-content {
    display: block !important;
    margin: 0 !important;
    padding: 0 !important;
    width: 100% !important;
    max-width: none !important;
    background: #ffffff !important;
    color: #111111 !important;
    box-shadow: none !important;
    border: none !important;
  }

  /* Crisp isolated print sheet */
  .om-print-sheet {
    display: block !important;
    width: 100% !important;
    background: #ffffff !important;
    color: #111111 !important;
    font-family: "Segoe UI", Arial, Helvetica, sans-serif !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .om-print-sheet * {
    box-shadow: none !important;
    text-shadow: none !important;
  }
  html body .om-print-head {
    display: flex !important;
    justify-content: space-between !important;
    align-items: flex-end !important;
    border-bottom: 2px solid #2C2620 !important;
    padding-bottom: 7px !important;
    margin-bottom: 9px !important;
  }
  html body .om-print-title {
    margin: 0 !important;
    font-size: 17px !important;
    font-weight: 700 !important;
    color: #1A1613 !important;
    letter-spacing: -0.01em !important;
  }
  html body .om-print-sub {
    margin: 2px 0 0 !important;
    font-size: 9.5px !important;
    color: #44403C !important;
  }
  html body .om-print-kpis {
    display: grid !important;
    grid-template-columns: repeat(6, minmax(0, 1fr)) !important;
    gap: 6px !important;
    margin-bottom: 10px !important;
  }
  html body .om-print-kpi {
    border: 1px solid #C8BEB3 !important;
    background: #F7F4EE !important;
    padding: 5px 8px !important;
    border-radius: 3px !important;
  }
  html body .om-print-kpi-l {
    display: block !important;
    font-size: 8px !important;
    font-weight: 700 !important;
    text-transform: uppercase !important;
    letter-spacing: 0.04em !important;
    color: #57504A !important;
  }
  html body .om-print-kpi-v {
    display: block !important;
    margin-top: 1px !important;
    font-size: 13px !important;
    font-weight: 700 !important;
    color: #111111 !important;
  }
  html body table.om-pt-table {
    width: 100% !important;
    border-collapse: collapse !important;
    font-size: 9px !important;
    line-height: 1.3 !important;
    background: #ffffff !important;
    color: #111111 !important;
  }
  html body table.om-pt-table thead {
    display: table-header-group !important;
  }
  html body table.om-pt-table tfoot {
    display: table-row-group !important;
  }
  html body table.om-pt-table th {
    background: #3A322B !important;
    color: #FFFFFF !important;
    font-weight: 700 !important;
    font-size: 8.5px !important;
    text-transform: uppercase !important;
    letter-spacing: 0.03em !important;
    text-align: left !important;
    padding: 5px 5px !important;
    border: 1px solid #3A322B !important;
    white-space: nowrap !important;
  }
  html body table.om-pt-table th.num,
  html body table.om-pt-table td.num {
    text-align: right !important;
    font-variant-numeric: tabular-nums !important;
    white-space: nowrap !important;
  }
  html body table.om-pt-table th.ctr,
  html body table.om-pt-table td.ctr {
    text-align: center !important;
    white-space: nowrap !important;
  }
  html body table.om-pt-table tbody tr {
    break-inside: avoid !important;
    page-break-inside: avoid !important;
  }
  html body table.om-pt-table tbody td {
    background: #FFFFFF !important;
    color: #111111 !important;
    border: 1px solid #D6CCC2 !important;
    padding: 4px 5px !important;
    vertical-align: middle !important;
  }
  html body table.om-pt-table tbody tr.alt td {
    background: #F4EFE9 !important;
    color: #111111 !important;
  }
  html body table.om-pt-table tbody td.po-cell {
    font-weight: 700 !important;
    color: #000000 !important;
    white-space: nowrap !important;
  }
  html body table.om-pt-table tfoot td {
    background: #EAE0D5 !important;
    color: #1A1613 !important;
    font-weight: 700 !important;
    border: 1px solid #A9957B !important;
    padding: 5px 5px !important;
    font-size: 9.5px !important;
  }
  html body .om-pt-status {
    display: inline-block !important;
    padding: 1px 5px !important;
    border-radius: 3px !important;
    font-size: 8px !important;
    font-weight: 700 !important;
    white-space: nowrap !important;
    border: 1px solid #78716C !important;
    color: #1C1917 !important;
    background: #F5F5F4 !important;
  }
  html body .om-pt-status.completed {
    border-color: #166534 !important;
    color: #14532D !important;
    background: #DCFCE7 !important;
  }
  html body .om-pt-status.progress {
    border-color: #92400E !important;
    color: #78350F !important;
    background: #FEF3C7 !important;
  }
  html body .om-pt-status.notstarted {
    border-color: #57534E !important;
    color: #1C1917 !important;
    background: #F5F5F4 !important;
  }
  html body .om-pt-status.unalloc {
    border-color: #991B1B !important;
    color: #7F1D1D !important;
    background: #FEE2E2 !important;
  }
}
`;

function buildOrderSheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  titleText: string,
  subtitleText: string,
  list: OrderResult[],
  sourceBy: Map<string, string>,
  machineLabelBy: Map<number, string>,
) {
  const ws = wb.addWorksheet(sheetName, {
    views: [{ state: "frozen", ySplit: 4, showGridLines: true }],
    pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const columns: { header: string; width: number }[] = [
    { header: "PO Number", width: 15 },
    { header: "KO (Legacy)", width: 13 },
    { header: "Material", width: 16 },
    { header: "Description", width: 42 },
    { header: "Gauge", width: 10 },
    { header: "Order Qty (m)", width: 15 },
    { header: "Produced (m)", width: 15 },
    { header: "Remaining (m)", width: 15 },
    { header: "Progress %", width: 12 },
    { header: "Status", width: 14 },
    { header: "State", width: 14 },
    { header: "Machine", width: 18 },
    { header: "Source", width: 10 },
    { header: "Flags / Notes", width: 22 },
  ];
  columns.forEach((c, idx) => { ws.getColumn(idx + 1).width = c.width; });

  ws.mergeCells(1, 1, 1, columns.length);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = titleText;
  titleCell.font = { name: "Calibri", size: 14, bold: true, color: { argb: XL.softIvory } };
  titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.darkBrown } };
  titleCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(1).height = 28;

  ws.mergeCells(2, 1, 2, columns.length);
  const subCell = ws.getCell(2, 1);
  subCell.value = subtitleText;
  subCell.font = { name: "Calibri", size: 10, italic: true, color: { argb: XL.charcoal } };
  subCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.lightBeige } };
  subCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(2).height = 19;

  ws.getRow(3).height = 8;

  const headerRow = ws.getRow(4);
  headerRow.height = 24;
  columns.forEach((c, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = c.header;
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: XL.softIvory } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.taupe } };
    cell.alignment = { vertical: "middle", horizontal: i >= 5 && i <= 8 ? "right" : "left", wrapText: true };
    cell.border = THIN_BORDER;
  });

  const firstDataRow = 5;
  list.forEach((r, idx) => {
    const rowNum = firstDataRow + idx;
    const row = ws.getRow(rowNum);
    row.height = 20;
    const machineText = r.machineNo !== null ? (machineLabelBy.get(r.machineNo) ?? String(r.machineNo)) : "Unallocated";
    const srcText = sourceBy.get(r.poNumber) === "manual" ? "Manual" : "Excel";

    const vals: (string | number | ExcelJS.CellFormulaValue)[] = [
      r.poNumber,
      r.ko || "-",
      r.materialCode || "",
      r.description || "",
      r.gauge || "",
      Number(r.qty ?? 0),
      Number(r.confirmedQty ?? 0),
      { formula: `MAX(0,F${rowNum}-G${rowNum})`, result: Number(r.remainingQty ?? Math.max(0, (r.qty ?? 0) - (r.confirmedQty ?? 0))) },
      { formula: `IFERROR(MIN(1,G${rowNum}/F${rowNum}),0)`, result: r.qty ? Math.min(1, r.confirmedQty / r.qty) : 0 },
      r.status,
      r.state,
      machineText,
      srcText,
      r.flags || "",
    ];

    const bg = idx % 2 === 0 ? XL.white : XL.softIvory;
    vals.forEach((v, cIdx) => {
      const cell = row.getCell(cIdx + 1);
      cell.value = v;
      cell.font = { name: "Calibri", size: 10, color: { argb: XL.charcoal }, bold: cIdx === 0 };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } };
      cell.border = THIN_BORDER;
      if (cIdx >= 5 && cIdx <= 7) {
        cell.numFmt = "#,##0";
        cell.alignment = { vertical: "middle", horizontal: "right" };
      } else if (cIdx === 8) {
        cell.numFmt = "0.0%";
        cell.alignment = { vertical: "middle", horizontal: "right" };
      } else {
        cell.alignment = { vertical: "middle", horizontal: cIdx === 4 || cIdx === 12 ? "center" : "left" };
      }
    });
  });

  if (list.length === 0) {
    ws.mergeCells(5, 1, 5, columns.length);
    const emptyCell = ws.getCell(5, 1);
    emptyCell.value = "No orders in this category.";
    emptyCell.font = { name: "Calibri", size: 10, italic: true, color: { argb: XL.muted } };
    emptyCell.alignment = { vertical: "middle", horizontal: "center" };
    emptyCell.border = THIN_BORDER;
    ws.getRow(5).height = 22;
  } else {
    const lastDataRow = firstDataRow + list.length - 1;
    const totRowNum = lastDataRow + 1;
    const totRow = ws.getRow(totRowNum);
    totRow.height = 24;
    const totalOrderQty = list.reduce((s, r) => s + Number(r.qty ?? 0), 0);
    const totalConfirmed = list.reduce((s, r) => s + Number(r.confirmedQty ?? 0), 0);
    const totalRemaining = list.reduce((s, r) => s + Number(r.remainingQty ?? Math.max(0, (r.qty ?? 0) - (r.confirmedQty ?? 0))), 0);

    for (let c = 1; c <= columns.length; c++) {
      const cell = totRow.getCell(c);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.darkBrown } };
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: XL.softIvory } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: "middle", horizontal: c >= 6 && c <= 9 ? "right" : "left" };
    }
    totRow.getCell(1).value = "TOTAL";
    totRow.getCell(4).value = { formula: `COUNTA(A${firstDataRow}:A${lastDataRow})&" Orders"`, result: `${list.length} Orders` };
    totRow.getCell(6).value = { formula: `SUM(F${firstDataRow}:F${lastDataRow})`, result: totalOrderQty };
    totRow.getCell(6).numFmt = "#,##0";
    totRow.getCell(7).value = { formula: `SUM(G${firstDataRow}:G${lastDataRow})`, result: totalConfirmed };
    totRow.getCell(7).numFmt = "#,##0";
    totRow.getCell(8).value = { formula: `SUM(H${firstDataRow}:H${lastDataRow})`, result: totalRemaining };
    totRow.getCell(8).numFmt = "#,##0";
    totRow.getCell(9).value = { formula: `IFERROR(G${totRowNum}/F${totRowNum},0)`, result: totalOrderQty ? totalConfirmed / totalOrderQty : 0 };
    totRow.getCell(9).numFmt = "0.0%";

    ws.autoFilter = {
      from: { row: 4, column: 1 },
      to: { row: lastDataRow, column: columns.length },
    };
  }
}

async function exportOrdersWorkbook(
  orders: OrderResult[],
  filteredRows: OrderResult[],
  filterSummary: string,
  hasActiveFilter: boolean,
  sourceBy: Map<string, string>,
  machineLabelBy: Map<number, string>,
  planStart: string,
) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Warp Knitting Planning & Reporting";
  wb.created = new Date();

  const notStarted = orders.filter(r => r.status === "Not started");
  const inProgress = orders.filter(r => r.status === "In progress");
  const completed = orders.filter(r => r.status === "Completed");
  const unallocated = orders.filter(r => r.state === "UNALLOCATED");

  const stamp = new Date().toISOString().slice(0, 10);
  const sub = `Plan Start: ${planStart || "-"}  |  Generated: ${stamp}  |  Filter: ${filterSummary}`;

  const ws = wb.addWorksheet("Summary", {
    views: [{ showGridLines: true }],
    pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 1 },
  });
  [26, 14, 18, 18, 18, 14].forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  ws.mergeCells(1, 1, 1, 6);
  const sTitle = ws.getCell(1, 1);
  sTitle.value = "Warp Knitting — Order Status Summary Report";
  sTitle.font = { name: "Calibri", size: 15, bold: true, color: { argb: XL.softIvory } };
  sTitle.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.darkBrown } };
  sTitle.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(1).height = 30;

  ws.mergeCells(2, 1, 2, 6);
  const sSub = ws.getCell(2, 1);
  sSub.value = sub;
  sSub.font = { name: "Calibri", size: 10, italic: true, color: { argb: XL.charcoal } };
  sSub.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.lightBeige } };
  sSub.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(2).height = 20;

  ws.getRow(3).height = 10;

  const sHeaders = ["Status Category", "PO Count", "Order Qty (m)", "Produced (m)", "Remaining (m)", "Completion %"];
  const sHeadRow = ws.getRow(4);
  sHeadRow.height = 24;
  sHeaders.forEach((h, i) => {
    const cell = sHeadRow.getCell(i + 1);
    cell.value = h;
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: XL.softIvory } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.taupe } };
    cell.alignment = { vertical: "middle", horizontal: i === 0 ? "left" : "right" };
    cell.border = THIN_BORDER;
  });

  const lastAll = Math.max(5, 4 + orders.length);
  const summaryDefs: { label: string; col: "J" | "K"; match: string; items: OrderResult[] }[] = [
    { label: "Not started", col: "J", match: "Not started", items: notStarted },
    { label: "In progress", col: "J", match: "In progress", items: inProgress },
    { label: "Completed", col: "J", match: "Completed", items: completed },
    { label: "Unallocated", col: "K", match: "UNALLOCATED", items: unallocated },
  ];

  summaryDefs.forEach((def, idx) => {
    const rNum = 5 + idx;
    const row = ws.getRow(rNum);
    row.height = 22;
    const bg = idx % 2 === 0 ? XL.white : XL.softIvory;
    const ordSum = def.items.reduce((s, r) => s + Number(r.qty ?? 0), 0);
    const prodSum = def.items.reduce((s, r) => s + Number(r.confirmedQty ?? 0), 0);
    const remSum = def.items.reduce((s, r) => s + Number(r.remainingQty ?? 0), 0);

    row.getCell(1).value = def.label;
    row.getCell(2).value = { formula: `COUNTIF('All Orders'!$${def.col}$5:$${def.col}$${lastAll},"${def.match}")`, result: def.items.length };
    row.getCell(3).value = { formula: `SUMIF('All Orders'!$${def.col}$5:$${def.col}$${lastAll},"${def.match}",'All Orders'!$F$5:$F$${lastAll})`, result: ordSum };
    row.getCell(4).value = { formula: `SUMIF('All Orders'!$${def.col}$5:$${def.col}$${lastAll},"${def.match}",'All Orders'!$G$5:$G$${lastAll})`, result: prodSum };
    row.getCell(5).value = { formula: `SUMIF('All Orders'!$${def.col}$5:$${def.col}$${lastAll},"${def.match}",'All Orders'!$H$5:$H$${lastAll})`, result: remSum };
    row.getCell(6).value = { formula: `IFERROR(D${rNum}/C${rNum},0)`, result: ordSum ? prodSum / ordSum : 0 };

    for (let c = 1; c <= 6; c++) {
      const cell = row.getCell(c);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } };
      cell.border = THIN_BORDER;
      cell.font = { name: "Calibri", size: 10, bold: c === 1, color: { argb: c === 2 && def.label === "Unallocated" ? XL.bronze : XL.charcoal } };
      cell.alignment = { vertical: "middle", horizontal: c === 1 ? "left" : "right" };
      if (c >= 2 && c <= 5) cell.numFmt = "#,##0";
      if (c === 6) cell.numFmt = "0.0%";
    }
  });

  const sTotRow = ws.getRow(9);
  sTotRow.height = 24;
  const allOrderSum = orders.reduce((s, r) => s + Number(r.qty ?? 0), 0);
  const allProdSum = orders.reduce((s, r) => s + Number(r.confirmedQty ?? 0), 0);
  const allRemSum = orders.reduce((s, r) => s + Number(r.remainingQty ?? 0), 0);

  sTotRow.getCell(1).value = "TOTAL ALL ORDERS";
  sTotRow.getCell(2).value = { formula: `COUNTA('All Orders'!$A$5:$A$${lastAll})`, result: orders.length };
  sTotRow.getCell(3).value = { formula: `SUM('All Orders'!$F$5:$F$${lastAll})`, result: allOrderSum };
  sTotRow.getCell(4).value = { formula: `SUM('All Orders'!$G$5:$G$${lastAll})`, result: allProdSum };
  sTotRow.getCell(5).value = { formula: `SUM('All Orders'!$H$5:$H$${lastAll})`, result: allRemSum };
  sTotRow.getCell(6).value = { formula: `IFERROR(D9/C9,0)`, result: allOrderSum ? allProdSum / allOrderSum : 0 };
  for (let c = 1; c <= 6; c++) {
    const cell = sTotRow.getCell(c);
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL.darkBrown } };
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: XL.softIvory } };
    cell.border = THIN_BORDER;
    cell.alignment = { vertical: "middle", horizontal: c === 1 ? "left" : "right" };
    if (c >= 2 && c <= 5) cell.numFmt = "#,##0";
    if (c === 6) cell.numFmt = "0.0%";
  }

  ws.mergeCells(11, 1, 11, 6);
  const noteCell = ws.getCell(11, 1);
  noteCell.value = "Note: All summary totals use live formulas linked to 'All Orders'. 'Unallocated' is tracked as a machine assignment state and may overlap with 'Not started' / 'In progress' orders.";
  noteCell.font = { name: "Calibri", size: 9, italic: true, color: { argb: XL.muted } };
  noteCell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
  ws.getRow(11).height = 28;

  if (hasActiveFilter) {
    buildOrderSheet(wb, "Filtered View", "Filtered Orders View", sub, filteredRows, sourceBy, machineLabelBy);
  }
  buildOrderSheet(wb, "All Orders", "All Production Orders", sub, orders, sourceBy, machineLabelBy);
  buildOrderSheet(wb, "Not Started", "Not Started Orders", sub, notStarted, sourceBy, machineLabelBy);
  buildOrderSheet(wb, "In Progress", "In Progress Orders", sub, inProgress, sourceBy, machineLabelBy);
  buildOrderSheet(wb, "Completed", "Completed Orders", sub, completed, sourceBy, machineLabelBy);
  buildOrderSheet(wb, "Unallocated", "Unallocated Orders", sub, unallocated, sourceBy, machineLabelBy);

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Warp_Knitting_Orders_${stamp}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function Inner({ doc, comp, orders, rollsByPo }: { doc: PlanDoc; comp: Computed; orders: OrderResult[]; rollsByPo: RollLite[] }) {
  const { canEditOrders, canChangeMachines, addOrder, updateOrder, deleteOrder, addConfirmation, removeConfirmation, changeMachine, busy } = usePlan();
  const [q, setQ] = usePersistentState("wk-ui:orders:q", "");
  const [status, setStatus] = usePersistentState("wk-ui:orders:status", "all");
  const [gauge, setGauge] = usePersistentState("wk-ui:orders:gauge", "all");
  const [source, setSource] = usePersistentState("wk-ui:orders:source", "all");
  const [tab, setTab] = usePersistentState<"orders" | "alloc" | "poko">("wk-ui:orders:tab", "orders");
  const [form, setForm] = useState<{ mode: "add" | "edit"; po: string; newPo: string; ko: string; material: string; description: string; qty: string } | null>(null);
  const [conf, setConf] = useState<{ po: string; qty: string; date: string; machine: string; note: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  const sourceBy = useMemo(() => { const m = new Map<string, string>(); doc.orders.forEach(o => m.set(o.poNumber, o.source)); return m; }, [doc.orders]);
  const machineLabelBy = useMemo(() => { const m = new Map<number, string>(); doc.machines.forEach(mc => m.set(mc.machineNo, `${mc.machineNo} - ${mc.gauge}`)); return m; }, [doc.machines]);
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
  const rowTotals = useMemo(() => ({
    qty: rows.reduce((s, r) => s + Number(r.qty ?? 0), 0),
    confirmed: rows.reduce((s, r) => s + Number(r.confirmedQty ?? 0), 0),
    remaining: rows.reduce((s, r) => s + Number(r.remainingQty ?? 0), 0),
  }), [rows]);

  const hasActiveFilter = Boolean(q.trim() || status !== "all" || gauge !== "all" || source !== "all");
  const filterSummary = [
    status === "all" ? "All statuses" : status,
    gauge === "all" ? "All gauges" : gauge,
    source === "all" ? "Excel + manual" : source,
    q.trim() ? `Search: "${q.trim()}"` : "",
  ].filter(Boolean).join(" · ");

  const manualConfs = conf ? doc.manualConfirmations.filter(m => m.poNumber === conf.po) : [];
  const confOrder = conf ? orders.find(r => r.poNumber === conf.po) ?? null : null;

  const submitForm = () => {
    if (!form) return;
    const qty = Number(form.qty);
    const ok = form.mode === "add"
      ? addOrder({ poNumber: form.newPo, ko: form.ko, materialCode: form.material, description: form.description, qty })
      : updateOrder(form.po, { poNumber: form.newPo, ko: form.ko, materialCode: form.material, description: form.description, qty });
    if (ok) setForm(null);
  };
  const submitConf = () => {
    if (!conf) return;
    const ok = addConfirmation({ poNumber: conf.po, qty: Number(conf.qty), prodDate: conf.date || null, machineNo: conf.machine ? Number(conf.machine) : null, note: conf.note });
    if (ok) setConf({ ...conf, qty: "", note: "" });
  };
  const handleDownloadExcel = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await exportOrdersWorkbook(orders, rows, filterSummary, hasActiveFilter, sourceBy, machineLabelBy, doc.params.planStart || "");
    } finally {
      setExporting(false);
    }
  };
  const handlePrint = () => {
    window.print();
  };
  const previewGauge = form ? gaugeOf(barGaugeFromDescription(form.description)) : "";

  const statusBadgeCls = (r: OrderResult) => {
    if (r.state === "UNALLOCATED") return "unalloc";
    if (r.status === "Completed") return "completed";
    if (r.status === "In progress") return "progress";
    return "notstarted";
  };

  return <>
    <style>{ORDER_PRINT_CSS}</style>

    {/* Dedicated crisp high-contrast print layout (hidden on screen, immune to dark theme CSS) */}
    <div className="om-print-sheet">
      <div className="om-print-head">
        <div>
          <h2 className="om-print-title">Warp Knitting — Order Management Report</h2>
          <p className="om-print-sub">Filter: {filterSummary} &nbsp;|&nbsp; Showing {rows.length} of {orders.length} orders &nbsp;|&nbsp; Plan Start: {doc.params.planStart || "-"}</p>
        </div>
        <p className="om-print-sub">Printed: {new Date().toLocaleString()}</p>
      </div>

      <div className="om-print-kpis">
        <div className="om-print-kpi"><span className="om-print-kpi-l">Orders (View)</span><strong className="om-print-kpi-v">{n0(rows.length)}</strong></div>
        <div className="om-print-kpi"><span className="om-print-kpi-l">Completed</span><strong className="om-print-kpi-v">{n0(t.done)}</strong></div>
        <div className="om-print-kpi"><span className="om-print-kpi-l">In progress</span><strong className="om-print-kpi-v">{n0(t.prog)}</strong></div>
        <div className="om-print-kpi"><span className="om-print-kpi-l">Not started</span><strong className="om-print-kpi-v">{n0(t.none)}</strong></div>
        <div className="om-print-kpi"><span className="om-print-kpi-l">Unallocated</span><strong className="om-print-kpi-v">{n0(t.un)}</strong></div>
        <div className="om-print-kpi"><span className="om-print-kpi-l">Remaining (View)</span><strong className="om-print-kpi-v">{n0(rowTotals.remaining)} m</strong></div>
      </div>

      <table className="om-pt-table">
        <thead>
          <tr>
            <th>PO</th>
            <th>KO</th>
            <th>Material</th>
            <th>Description</th>
            <th className="ctr">Gauge</th>
            <th className="num">Order Qty</th>
            <th className="num">Produced</th>
            <th className="num">Remaining</th>
            <th className="num">Progress</th>
            <th className="ctr">Status</th>
            <th>Machine</th>
            <th className="ctr">Source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const p = r.qty ? Math.min(1, r.confirmedQty / r.qty) : 0;
            const mLabel = r.machineNo !== null ? (machineLabelBy.get(r.machineNo) ?? String(r.machineNo)) : "Unallocated";
            const srcLabel = sourceBy.get(r.poNumber) === "manual" ? "Manual" : "Excel";
            return (
              <tr key={r.poNumber} className={i % 2 === 1 ? "alt" : ""}>
                <td className="po-cell">{r.poNumber}</td>
                <td>{r.ko || "-"}</td>
                <td>{r.materialCode}</td>
                <td>{r.description}</td>
                <td className="ctr">{r.gauge || "-"}</td>
                <td className="num">{n0(r.qty)}</td>
                <td className="num">{n0(r.confirmedQty)}</td>
                <td className="num">{n0(r.remainingQty)}</td>
                <td className="num">{pct(p, 0)}</td>
                <td className="ctr"><span className={`om-pt-status ${statusBadgeCls(r)}`}>{r.state === "UNALLOCATED" ? "Unallocated" : r.status}</span></td>
                <td>{mLabel}</td>
                <td className="ctr">{srcLabel}</td>
              </tr>
            );
          })}
        </tbody>
        {rows.length > 0 && (
          <tfoot>
            <tr>
              <td colSpan={4}>TOTAL ({rows.length} Orders)</td>
              <td />
              <td className="num">{n0(rowTotals.qty)}</td>
              <td className="num">{n0(rowTotals.confirmed)}</td>
              <td className="num">{n0(rowTotals.remaining)}</td>
              <td className="num">{pct(rowTotals.qty ? rowTotals.confirmed / rowTotals.qty : 0, 0)}</td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        )}
      </table>
    </div>

    {/* Screen UI (hidden when printing) */}
    <div className="om-screen-only">
      <Title title="Order Management" subtitle="Every order of the open monthly plan with its KO (legacy order), machine and produced quantity. Update machine numbers in bulk or load the PO to KO mapping from Excel on the tabs below."
        action={<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="pl-btn" onClick={handleDownloadExcel} disabled={exporting || orders.length === 0} title="Download multi-sheet Excel (Summary, All Orders, Not Started, In Progress, Completed, Unallocated)">
            <Download size={15} />{exporting ? "Exporting..." : "Download Excel"}
          </button>
          <button className="pl-btn" onClick={handlePrint} disabled={orders.length === 0} title="Print current order view">
            <Printer size={15} />Print
          </button>
          {canEditOrders && <button className="pl-btn primary" onClick={() => setForm({ mode: "add", po: "", newPo: "", ko: "", material: "", description: "", qty: "" })}><Plus size={15} />Add order</button>}
        </div>} />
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
        <span className="grow" />
        <span style={{ fontSize: 12.5, color: "#6b7a75" }}>{rows.length} of {orders.length}</span>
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
                {canEditOrders && <><button className="pl-btn small" title="Edit order" onClick={() => setForm({ mode: "edit", po: r.poNumber, newPo: r.poNumber, ko: r.ko, material: r.materialCode, description: r.description, qty: String(r.qty ?? "") })}><Edit3 size={13} /></button>{" "}
                  <button className="pl-btn small danger" title="Delete order from month" onClick={() => { if (window.confirm(`Delete PO ${r.poNumber}${r.ko ? ` (KO ${r.ko})` : ""} (${n0(r.qty)} m) from this month?\nIts manual confirmations and production records will also be removed so the monthly total is reduced.`)) deleteOrder(r.poNumber); }}><Trash2 size={13} /> Delete</button></>}
              </td>
            </tr>;
          })}
          {rows.length === 0 && <tr><td colSpan={13} style={{ textAlign: "center", padding: 28, color: "#78857f" }}>No orders match the filters.</td></tr>}</tbody>
        </table>
      </div>
      {busy && <p style={{ fontSize: 12.5, color: "#6b7a75" }}>Working with the database...</p>}
      </>}

      {form && (() => {
        const autoPo = nextPoNumber(doc);
        const autoKo = nextKoNumber(doc);
        return <Modal title={form.mode === "add" ? "Add order" : `Edit PO ${form.po}`} onClose={() => setForm(null)}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label className="pl-label-f" style={{ marginBottom: 4 }}>PO number</label>
                {form.mode === "add" && <button type="button" className="pl-btn small" style={{ padding: "1px 7px", fontSize: 11, marginBottom: 4 }} onClick={() => setForm({ ...form, newPo: autoPo })}>Auto</button>}
              </div>
              <input className="pl-input" style={{ width: "100%" }} placeholder={form.mode === "add" ? `Auto: ${autoPo}` : ""} value={form.newPo} onChange={e => setForm({ ...form, newPo: e.target.value })} />
            </div>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label className="pl-label-f" style={{ marginBottom: 4 }}>KO (Legacy)</label>
                {form.mode === "add" && <button type="button" className="pl-btn small" style={{ padding: "1px 7px", fontSize: 11, marginBottom: 4 }} onClick={() => setForm({ ...form, ko: autoKo })}>Auto</button>}
              </div>
              <input className="pl-input" style={{ width: "100%" }} placeholder={form.mode === "add" ? `Auto: ${autoKo}` : "e.g. 10002"} value={form.ko} onChange={e => setForm({ ...form, ko: e.target.value })} />
            </div>
            <div>
              <label className="pl-label-f" style={{ marginBottom: 4 }}>Material code</label>
              <input className="pl-input" style={{ width: "100%" }} value={form.material} onChange={e => setForm({ ...form, material: e.target.value })} />
            </div>
          </div>
          {form.mode === "add" && <div style={{ fontSize: 11.5, color: "#78857f", marginTop: 4 }}>Leave PO number or KO (Legacy) blank to automatically generate the next number in the system.</div>}
          <label className="pl-label-f" style={{ marginTop: 12 }}>Description <small>(must contain the bar &amp; gauge, e.g. "10001 0 0 2BAR 28G ...")</small></label>
          <input className="pl-input" style={{ width: "100%" }} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
          <div style={{ fontSize: 12, margin: "6px 0 12px", color: previewGauge ? "#10b981" : "#f59e0b" }}>{previewGauge ? `Gauge found: ${previewGauge}` : "No gauge found yet - the order would be UNALLOCATED."}</div>
          <label className="pl-label-f">Order quantity (m)</label><input className="pl-input" type="number" min={0} value={form.qty} onChange={e => setForm({ ...form, qty: e.target.value })} />
          <div className="pl-toolbar" style={{ marginTop: 16 }}>
            <button className="pl-btn primary" onClick={submitForm}>{form.mode === "add" ? "Add order" : "Apply changes"}</button>
            <button className="pl-btn" onClick={() => setForm(null)}>Cancel</button>
            {form.mode === "edit" && <>
              <span className="grow" />
              <button className="pl-btn danger" onClick={() => {
                if (window.confirm(`Delete PO ${form.po}${form.ko ? ` (KO ${form.ko})` : ""} from this month?\nIts manual confirmations and production records will also be removed so the monthly total is reduced.`)) {
                  deleteOrder(form.po);
                  setForm(null);
                }
              }}><Trash2 size={13} /> Delete from month</button>
            </>}
          </div>
          <p style={{ fontSize: 12, color: "#78857f" }}>Changes are saved to the database when you press "Save changes".</p>
        </Modal>;
      })()}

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
    </div>
  </>;
}
