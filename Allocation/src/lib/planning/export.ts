// Exports: formatted Excel workbook (ExcelJS, with live formulas), Gantt PNG / PDF, CSV validation report.
import jsPDF from "jspdf";
import type { Computed, GanttData, PlanDoc } from "./plan.ts";
import { buildGantt } from "./plan.ts";
import { addDaysIso, isoToDays, isWorkingDay, todayIso } from "./dates.ts";
import type { ValidationIssue } from "./types.ts";
import { issuesToCsv } from "./parse.ts";
import { rate16 } from "./derive.ts";

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadText(text: string, fileName: string, mime = "text/csv") {
  downloadBlob(new Blob([text], { type: mime + ";charset=utf-8" }), fileName);
}

export function downloadValidationCsv(issues: ValidationIssue[], fileName: string) {
  downloadText(issuesToCsv(issues), fileName);
}

const COLORS = { planned: "FF0F7770", progress: "FFF59E0B", completed: "FF10B981", delayed: "FFDC2626", off: "FFE7E5E4", head: "FF0F3D3E" };

export async function exportPlanWorkbook(doc: PlanDoc, comp: Computed): Promise<void> {
  const mod: any = await import("exceljs");
  const ExcelJS: any = mod.default ?? mod;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Warp Knitting Planning";
  wb.created = new Date();
  const head = (ws: any, row: number) => {
    const r = ws.getRow(row);
    r.font = { bold: true, color: { argb: "FFFFFFFF" } };
    r.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.head } };
    r.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    r.height = 30;
  };
  const P = doc.params;

  // 1. Production upload - the orders as uploaded + derived columns (formulas)
  const s1 = wb.addWorksheet("Production upload", { views: [{ state: "frozen", ySplit: 1 }] });
  s1.addRow(["Line", "PO Number", "Material Code", "Material Description", "Greige ID", "Bar & Gauge", "MTR/16HR rate", "Order Qty", "Run hours (full order)", "Day Required", "KO (Legacy)"]);
  head(s1, 1);
  comp.final.orders.forEach((r, i) => {
    const row = i + 2;
    s1.addRow([r.line, r.poNumber, r.materialCode, r.description, r.greigeId, r.barGauge, r.rate ?? "", r.qty ?? "", null, null, r.ko]);
    if (r.rate !== null && r.qty !== null) {
      s1.getCell(row, 9).value = { formula: `H${row}/G${row}*${P.hoursPerDay}`, result: r.fullHours ?? 0 };
      s1.getCell(row, 10).value = { formula: `INT(H${row}/G${row})&" day "&ROUND(MOD(H${row}/G${row},1)*${P.hoursPerDay},0)&" hours"`, result: r.dayRequiredText };
    }
    s1.getCell(row, 7).numFmt = "#,##0.00"; s1.getCell(row, 8).numFmt = "#,##0"; s1.getCell(row, 9).numFmt = "0.0";
  });
  [6, 14, 14, 44, 13, 12, 14, 12, 16, 16, 12].forEach((w, i) => { s1.getColumn(i + 1).width = w; });

  // 2. Production PDAY - rate table (MTR/16HR is a live formula)
  const s2 = wb.addWorksheet("Production PDAY", { views: [{ state: "frozen", ySplit: 1 }] });
  s2.addRow(["GrgProduct", "Mtr/Day", "MTR/16HR"]);
  head(s2, 1);
  doc.rates.forEach((r, i) => {
    s2.addRow([r.greigeId, r.mtrPerDay, null]);
    s2.getCell(i + 2, 3).value = { formula: `(B${i + 2}/24)*16`, result: rate16(r.mtrPerDay) };
    s2.getCell(i + 2, 3).numFmt = "#,##0.00";
  });
  [16, 12, 14].forEach((w, i) => { s2.getColumn(i + 1).width = w; });

  // 3. Production confirmations (production progress per PO)
  const s3 = wb.addWorksheet("Production Confirmations", { views: [{ state: "frozen", ySplit: 1 }] });
  s3.addRow(["PO Number", "Order Qty", "Confirmed Qty", "Remaining Qty", "% Complete", "Status", "Production machine", "KO (Legacy)"]);
  head(s3, 1);
  comp.final.orders.forEach((r, i) => {
    const row = i + 2;
    s3.addRow([r.poNumber, r.qty ?? 0, r.confirmedQty, null, null, r.status, comp.actualMachine.get(r.poNumber) ?? "", r.ko]);
    s3.getCell(row, 4).value = { formula: `MAX(0,B${row}-C${row})`, result: r.remainingQty ?? 0 };
    s3.getCell(row, 5).value = { formula: `IF(B${row}>0,MIN(1,C${row}/B${row}),0)`, result: r.qty ? Math.min(1, r.confirmedQty / r.qty) : 0 };
    s3.getCell(row, 5).numFmt = "0%";
    [2, 3, 4].forEach(c => { s3.getCell(row, c).numFmt = "#,##0"; });
  });
  [14, 12, 14, 14, 12, 14, 18].forEach((w, i) => { s3.getColumn(i + 1).width = w; });

  // 4. Final machine allocation
  const s4 = wb.addWorksheet("Final Machine Allocation", { views: [{ state: "frozen", ySplit: 1, xSplit: 2 }] });
  s4.addRow(["PO Number", "Description", "Gauge", "Order Qty", "Assigned Machine", "Automatic Machine", "Manual change?", "Planned Qty", "Produced Qty", "Remaining Qty",
    "Run hours", "Seq on machine", "Planned start", "Planned end", "Status", "Allocation state", "Within month?", "Notes", "KO (Legacy)", "Machine hours / day"]);
  head(s4, 1);
  const autoBy = new Map<string, number | null>();
  comp.auto.orders.forEach(r => autoBy.set(r.poNumber, r.state === "ALLOCATED" ? r.machineNo : null));
  const manualBy = new Map<string, boolean>();
  doc.orders.forEach(o => manualBy.set(o.poNumber, o.lockedMachine !== null));
  comp.final.orders.forEach((r, i) => {
    const row = i + 2;
    s4.addRow([r.poNumber, r.description, r.gauge, r.qty ?? 0, r.state === "ALLOCATED" ? r.machineNo : r.state, autoBy.get(r.poNumber) ?? "", manualBy.get(r.poNumber) ? "MANUAL" : "",
      r.state === "ALLOCATED" ? r.remainingQty ?? 0 : 0, r.confirmedQty, null, r.state === "ALLOCATED" ? r.runHours ?? 0 : 0, r.seqOnMachine ?? "", r.startDate ?? "", r.endDate ?? "",
      r.status, r.state, r.finishesWithinMonth, r.note, r.ko, r.machineNo !== null ? (comp.final.machineLoad.find(m => m.machineNo === r.machineNo)?.workingHours ?? "") : ""]);
    s4.getCell(row, 10).value = { formula: `MAX(0,D${row}-I${row})`, result: r.remainingQty ?? 0 };
    [4, 8, 9, 10].forEach(c => { s4.getCell(row, c).numFmt = "#,##0"; });
    s4.getCell(row, 11).numFmt = "0.0";
    if (manualBy.get(r.poNumber)) s4.getCell(row, 7).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFE699" } };
    if (r.state === "UNALLOCATED") s4.getCell(row, 5).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8CBAD" } };
  });
  [14, 40, 8, 11, 12, 12, 11, 12, 12, 12, 10, 9, 13, 13, 12, 14, 11, 70, 12, 12].forEach((w, i) => { s4.getColumn(i + 1).width = w; });
  s4.autoFilter = { from: "A1", to: `T${comp.final.orders.length + 1}` };
  const lastRow = comp.final.orders.length + 1;

  // 5. Machine-wise summary (formulas reference the allocation sheet)
  const s5 = wb.addWorksheet("Machine-wise Summary", { views: [{ state: "frozen", ySplit: 1 }] });
  s5.addRow(["Machine No.", "Bar & Gauge", "Gauge", "Orders", "Allocated Qty", "Load (hrs)", "Capacity (hrs)", "Utilization %", "Flag", "Idle capacity (hrs)", "Last finish", "Operating hours / day"]);
  head(s5, 1);
  comp.final.machineLoad.forEach((m, i) => {
    const row = i + 2;
    s5.addRow([m.machineNo, m.group, m.gauge, null, null, null, m.capacityHours, null, null, null, m.lastFinish ?? "", m.workingHours]);
    const rng = (c: string) => `'Final Machine Allocation'!$${c}$2:$${c}$${lastRow}`;
    s5.getCell(row, 4).value = { formula: `COUNTIF(${rng("E")},A${row})`, result: m.orders };
    s5.getCell(row, 5).value = { formula: `SUMIF(${rng("E")},A${row},${rng("H")})`, result: m.allocatedQty };
    s5.getCell(row, 6).value = { formula: `SUMIF(${rng("E")},A${row},${rng("K")})`, result: m.loadHours };
    s5.getCell(row, 8).value = { formula: `IF(G${row}>0,F${row}/G${row},0)`, result: m.utilization };
    s5.getCell(row, 9).value = { formula: `IF(D${row}=0,"IDLE",IF(H${row}>${P.overloadThreshold},"OVERLOAD",IF(H${row}>${P.warnThreshold},"NEAR LIMIT","OK")))`, result: m.flag === "IDLE - no orders" ? "IDLE" : m.flag };
    s5.getCell(row, 10).value = { formula: `MAX(0,G${row}-F${row})`, result: m.idleHours };
    s5.getCell(row, 5).numFmt = "#,##0"; s5.getCell(row, 6).numFmt = "#,##0.0"; s5.getCell(row, 7).numFmt = "#,##0.0"; s5.getCell(row, 8).numFmt = "0.0%"; s5.getCell(row, 10).numFmt = "#,##0.0";
  });
  const mEnd = comp.final.machineLoad.length + 1;
  s5.addRow(["TOTAL", "", "", { formula: `SUM(D2:D${mEnd})` }, { formula: `SUM(E2:E${mEnd})` }, { formula: `SUM(F2:F${mEnd})` }, { formula: `SUM(G2:G${mEnd})` }, { formula: `IF(G${mEnd + 1}>0,F${mEnd + 1}/G${mEnd + 1},0)` }, "", { formula: `SUM(J2:J${mEnd})` }, ""]);
  s5.getRow(mEnd + 1).font = { bold: true };
  s5.getCell(mEnd + 1, 8).numFmt = "0.0%";
  [12, 14, 8, 9, 14, 12, 14, 13, 12, 16, 13, 14].forEach((w, i) => { s5.getColumn(i + 1).width = w; });
  s5.addConditionalFormatting({ ref: `I2:I${mEnd}`, rules: [
    { type: "cellIs", operator: "equal", formulae: ['"OVERLOAD"'], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFF8CBAD" } } } },
    { type: "cellIs", operator: "equal", formulae: ['"NEAR LIMIT"'], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFFE699" } } } },
    { type: "cellIs", operator: "equal", formulae: ['"OK"'], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFC6EFCE" } } } }
  ] });

  // 6. Production summary
  const s6 = wb.addWorksheet("Production Summary");
  s6.addRow(["Measure", "Value"]); head(s6, 1);
  const A = (c: string) => `'Final Machine Allocation'!$${c}$2:$${c}$${lastRow}`;
  const t = comp.final.totals;
  const rows: Array<[string, any, string?]> = [
    ["Plan month", doc.planMonth],
    ["Total PO count", { formula: `COUNTA(${A("A")})`, result: t.poCount }],
    ["Total order quantity (m)", { formula: `SUM(${A("D")})`, result: t.totalOrderQty }, "#,##0"],
    ["Total produced / confirmed (m)", { formula: `SUM(${A("I")})`, result: t.totalConfirmedQty }, "#,##0"],
    ["Total remaining (m)", { formula: `SUM(${A("J")})`, result: t.totalRemainingQty }, "#,##0"],
    ["Total planned / allocated quantity (m)", { formula: `SUM(${A("H")})`, result: t.totalAllocatedQty }, "#,##0"],
    ["Completed orders", { formula: `COUNTIF(${A("O")},"Completed")`, result: t.completed }],
    ["In progress orders", { formula: `COUNTIF(${A("O")},"In progress")`, result: t.inProgress }],
    ["Not started orders", { formula: `COUNTIF(${A("O")},"Not started")`, result: t.notStarted }],
    ["Unallocated orders", { formula: `COUNTIF(${A("P")},"UNALLOCATED")`, result: t.unallocated }],
    ["Orders finishing after month end", { formula: `COUNTIF(${A("Q")},"LATE")`, result: t.late }],
    ["Overall machine utilization", { formula: `'Machine-wise Summary'!H${mEnd + 1}`, result: t.utilization }, "0.0%"],
    ["Automatic vs manual machine changes", comp.final.orders.filter(r => r.state === "ALLOCATED" && autoBy.get(r.poNumber) !== r.machineNo).length]
  ];
  rows.forEach((r, i) => { s6.addRow([r[0], r[1]]); if (r[2]) s6.getCell(i + 2, 2).numFmt = r[2]; });
  s6.getColumn(1).width = 42; s6.getColumn(2).width = 18;

  // 6b. Production uploads (cumulative / daily ledger) - the history behind the Produced column
  const s7 = wb.addWorksheet("Production Uploads", { views: [{ state: "frozen", ySplit: 1 }] });
  s7.addRow(["Uploaded", "File", "Mode", "Production date", "PO Number", "KO (Legacy)", "Uploaded qty", "Produced before", "Produced after", "Above order qty?"]);
  head(s7, 1);
  const batchBy = new Map<string, (typeof doc.batches)[number]>();
  (doc.batches ?? []).forEach(b => batchBy.set(b.id, b));
  (doc.productionRecords ?? []).forEach(rec => {
    const b = batchBy.get(rec.batchId);
    s7.addRow([b ? b.createdAt.slice(0, 19).replace("T", " ") : "", b ? b.fileName : "", rec.mode, rec.productionDate ?? "", rec.poNumber, comp.koByPo.get(rec.poNumber) ?? "", rec.qty, rec.producedBefore, rec.producedAfter, rec.flagged ? "YES" : ""]);
  });
  [19, 30, 12, 14, 14, 12, 14, 16, 16, 14].forEach((w, i) => { s7.getColumn(i + 1).width = w; });

  // 7. Gantt chart (cells are coloured; hover/column header shows the date)
  const g = buildGantt(doc, comp, todayIso());
  addGanttSheet(wb, "Gantt Chart", doc, comp, g);

  const buf = await wb.xlsx.writeBuffer();
  downloadBlob(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `Machine_Allocation_${doc.planMonth.slice(0, 7)}_v${doc.version}.xlsx`);
}

function ganttRange(doc: PlanDoc, g: GanttData): { start: string; end: string } {
  let start = doc.params.planStart;
  let end = doc.params.planEnd;
  g.jobs.forEach(j => { if (j.start < start) start = j.start; if (j.end > end) end = j.end; });
  return { start, end };
}

function addGanttSheet(wb: any, name: string, doc: PlanDoc, comp: Computed, g: GanttData) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", xSplit: 4, ySplit: 2 }] });
  const range = ganttRange(doc, g);
  const days = isoToDays(range.end) - isoToDays(range.start) + 1;
  const firstCol = 5;
  ws.getCell(1, 1).value = "Machine";
  ws.getCell(1, 2).value = "Gauge";
  ws.getCell(1, 3).value = "PO Number";
  ws.getCell(1, 4).value = "Qty / Remaining";
  for (let d = 0; d < days; d++) {
    const iso = addDaysIso(range.start, d);
    const c1 = ws.getCell(1, firstCol + d);
    c1.value = new Date(iso + "T00:00:00Z").toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
    const c2 = ws.getCell(2, firstCol + d);
    c2.value = Number(iso.slice(8, 10));
    ws.getColumn(firstCol + d).width = 3.4;
    [c1, c2].forEach(c => { c.alignment = { horizontal: "center" }; c.font = { size: 8, bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: isWorkingDay(iso, doc.params.weekendCode, (doc.params.holidays ?? []).map(h => h.date)) ? COLORS.head : "FF8B918A" } }; });
  }
  [1, 2, 3, 4].forEach(c => { const cell = ws.getCell(2, c); cell.font = { bold: true, color: { argb: "FFFFFFFF" } }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.head } }; ws.getCell(1, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.head } }; ws.getCell(1, c).font = { bold: true, color: { argb: "FFFFFFFF" } }; });
  [12, 8, 14, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  let row = 3;
  const machines = comp.final.machineLoad;
  machines.forEach(m => {
    const jobs = g.jobs.filter(j => j.machineNo === m.machineNo).sort((a, b) => (a.start < b.start ? -1 : 1));
    if (jobs.length === 0) { ws.getCell(row, 1).value = m.machineNo; ws.getCell(row, 2).value = m.gauge; ws.getCell(row, 3).value = "(idle)"; row++; return; }
    jobs.forEach(j => {
      ws.getCell(row, 1).value = m.machineNo; ws.getCell(row, 2).value = m.gauge; ws.getCell(row, 3).value = j.poNumber;
      ws.getCell(row, 4).value = `${Math.round(j.qty)} / ${Math.round(j.remaining)}`;
      const color = j.kind === "completed" ? COLORS.completed : j.kind === "progress" ? COLORS.progress : j.kind === "delayed" ? COLORS.delayed : COLORS.planned;
      for (let d = 0; d < days; d++) {
        const iso = addDaysIso(range.start, d);
        if (iso >= j.start && iso <= j.end) ws.getCell(row, firstCol + d).fill = { type: "pattern", pattern: "solid", fgColor: { argb: color } };
        else if (!isWorkingDay(iso, doc.params.weekendCode, (doc.params.holidays ?? []).map(h => h.date))) ws.getCell(row, firstCol + d).fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.off } };
      }
      row++;
    });
  });
  ws.getCell(row + 1, 1).value = "Legend: teal = planned, amber = in progress (remaining), green = completed (actual production dates), red = delayed, grey = non-working day";
  ws.getCell(row + 1, 1).font = { italic: true, size: 9 };
}

// ---- Gantt image / PDF (drawn straight to a canvas so it never depends on screenshots) --------

export interface GanttDrawOptions { dayWidth: number; rowHeight: number; machineNos?: number[] }

export function drawGanttCanvas(doc: PlanDoc, comp: Computed, g: GanttData, opts: GanttDrawOptions): HTMLCanvasElement {
  const range = ganttRange(doc, g);
  const days = isoToDays(range.end) - isoToDays(range.start) + 1;
  const dw = opts.dayWidth;
  const rh = opts.rowHeight;
  const labelW = 150;
  const headH = 44;
  const machines = comp.final.machineLoad.filter(m => !opts.machineNos || opts.machineNos.indexOf(m.machineNo) >= 0);
  const canvas = document.createElement("canvas");
  const width = labelW + days * dw + 20;
  const height = headH + machines.length * rh + 70;
  const scale = 2;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#FFFFFF"; ctx.fillRect(0, 0, width, height);
  ctx.font = "bold 13px sans-serif"; ctx.fillStyle = "#0F3D3E";
  ctx.fillText(`Machine Gantt - ${doc.title || doc.planMonth}`, 10, 18);
  ctx.font = "10px sans-serif";
  for (let d = 0; d < days; d++) {
    const iso = addDaysIso(range.start, d);
    const x = labelW + d * dw;
    const work = isWorkingDay(iso, doc.params.weekendCode, (doc.params.holidays ?? []).map(h => h.date));
    ctx.fillStyle = work ? "#0F3D3E" : "#8B918A";
    ctx.fillRect(x, 24, dw - 1, 18);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(iso.slice(8, 10), x + 2, 37);
    if (!work) { ctx.fillStyle = "#F1EFEA"; ctx.fillRect(x, headH, dw - 1, machines.length * rh); }
  }
  machines.forEach((m, i) => {
    const y = headH + i * rh;
    ctx.fillStyle = i % 2 ? "#FAFAF7" : "#FFFFFF";
    ctx.strokeStyle = "#E7E5E4"; ctx.beginPath(); ctx.moveTo(0, y + rh); ctx.lineTo(width, y + rh); ctx.stroke();
    ctx.fillStyle = "#23413E"; ctx.font = "bold 11px sans-serif";
    ctx.fillText(`${m.machineNo}  ${m.gauge}`, 8, y + rh / 2 + 4);
    g.jobs.filter(j => j.machineNo === m.machineNo).forEach(j => {
      const s = isoToDays(j.start) - isoToDays(range.start);
      const e = isoToDays(j.end) - isoToDays(range.start);
      const x = labelW + s * dw;
      const w = Math.max(dw, (e - s + 1) * dw - 1);
      const color = j.kind === "completed" ? "#10B981" : j.kind === "progress" ? "#F59E0B" : j.kind === "delayed" ? "#DC2626" : "#0F7770";
      ctx.fillStyle = color; ctx.fillRect(x, y + 4, w, rh - 8);
      if (j.percent > 0 && j.kind !== "completed") { ctx.fillStyle = "rgba(255,255,255,.35)"; ctx.fillRect(x, y + 4, w * j.percent, rh - 8); }
      ctx.fillStyle = "#FFFFFF"; ctx.font = "9px sans-serif";
      if (w > 40) ctx.fillText(j.poNumber.slice(-6), x + 3, y + rh / 2 + 3);
    });
  });
  const today = todayIso();
  if (today >= range.start && today <= range.end) {
    const x = labelW + (isoToDays(today) - isoToDays(range.start)) * dw + dw / 2;
    ctx.strokeStyle = "#EF4444"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, 24); ctx.lineTo(x, headH + machines.length * rh); ctx.stroke(); ctx.lineWidth = 1;
  }
  const ly = headH + machines.length * rh + 22;
  const legend: Array<[string, string]> = [["#0F7770", "Planned"], ["#F59E0B", "In progress"], ["#10B981", "Completed"], ["#DC2626", "Delayed"], ["#F1EFEA", "Non-working day"]];
  legend.forEach((l, i) => { ctx.fillStyle = l[0]; ctx.fillRect(10 + i * 120, ly, 12, 12); ctx.fillStyle = "#23413E"; ctx.font = "10px sans-serif"; ctx.fillText(l[1], 28 + i * 120, ly + 10); });
  return canvas;
}

export function downloadGanttPng(canvas: HTMLCanvasElement, fileName: string) {
  canvas.toBlob(b => { if (b) downloadBlob(b, fileName); }, "image/png");
}

export function downloadGanttPdf(canvas: HTMLCanvasElement, fileName: string) {
  const w = canvas.width / 2;
  const h = canvas.height / 2;
  const pdf = new jsPDF({ orientation: w >= h ? "landscape" : "portrait", unit: "pt", format: [w + 20, h + 20] });
  pdf.addImage(canvas.toDataURL("image/png"), "PNG", 10, 10, w, h);
  pdf.save(fileName);
}
