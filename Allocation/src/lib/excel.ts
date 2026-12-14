import * as XLSX from "xlsx";
import ExcelJS from "exceljs";
import type { Report, ReportInput, StockCategory } from "../types";
import { emptyReport, STOCK_CATEGORIES } from "../types";

type Row = Record<string, unknown>;
const clean = (v: unknown) => String(v ?? "").trim();
const numeric = (v: unknown) => {
  if (v === undefined || v === null || v === "") return 0;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : NaN;
};
const get = (row: Row, key: string) => {
  const found = Object.keys(row).find(
    (k) => k.toLowerCase().replace(/[^a-z0-9]/g, "") === key.toLowerCase().replace(/[^a-z0-9]/g, "")
  );
  return found ? row[found] : undefined;
};
const asDate = (v: unknown, fallback: string) => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number") {
    const d = XLSX.SSF.parse_date_code(v);
    if (d) return `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
  }
  const s = clean(v);
  if (!s) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
};

export function downloadTemplate() {
  const wb = XLSX.utils.book_new();
  const production = [
    {
      ReportingDate: "2026-11-17",
      ProductionDate: "2026-11-16",
      MonthlyOrderMTR: 682365,
      MonthlyProductionMTR: 323086,
      MonthlyProductionKG: 40807.92,
      MonthlyProductionRolls: 1837,
      SAPConfirmationMTR: 323086,
      DailyProductionMTR: 32694,
      DailyProductionKG: 3689.04,
      DailyProductionRolls: 157,
      DailyTargetMTR: 26200,
      ColumbiaMTR: 10260,
      ColumbiaKG: 1363.1,
      ColumbiaRolls: 54,
      ColumbiaTargetMTR: 15360,
      Remarks: "",
    },
  ];
  const stock = [
    { Category: "Physical Greige", MTR: 409104, KG: 57834.32, Rolls: 2564 },
    { Category: "Glostom Greige", MTR: 86471, KG: 13023.72, Rolls: 662 },
    { Category: "SAP Greige", MTR: 404286, KG: "", Rolls: 2624 },
    { Category: "Glostom SAP", MTR: 87344, KG: "", Rolls: 667 },
    { Category: "Columbia", MTR: 27472, KG: 3649.45, Rolls: 151 },
    { Category: "YOC-TNF", MTR: 4720, KG: 1179.05, Rolls: 59 },
    { Category: "3D Mesh", MTR: 10322, KG: 5189.6, Rolls: 259 },
  ];
  const resources = [
    ["Field", "Value"],
    ["APM_Yarn_KG", 453252.01],
    ["SAP_Yarn_KG", 453152.21],
    ["TotalPresent", 21],
    ["TotalRequired", 25],
    ["ShiftingPresent", 14],
    ["ShiftingRequired", 17],
    ["GeneralPresent", 7],
    ["GeneralRequired", 8],
    ["Leave", 4],
    ["WarpingMachines", 6],
    ["KnittingMachines", 12],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(production), "Production");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stock), "Stock");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resources), "Resources");
  XLSX.writeFile(wb, "warp-knitting-daily-report-template.xlsx");
}

export async function parseWorkbook(file: File): Promise<{ report: ReportInput; errors: string[]; warnings: string[] }> {
  const data = await file.arrayBuffer();
  const wb = XLSX.read(data, { type: "array", cellDates: true });
  const errors: string[] = [];
  const warnings: string[] = [];
  const sheetRows = (name: string): Row[] => {
    const sheet = wb.Sheets[name];
    return sheet ? XLSX.utils.sheet_to_json<Row>(sheet, { defval: "" }) : [];
  };
  const p = sheetRows("Production")[0] ?? {};
  const report = emptyReport();
  const assignNum = (key: keyof ReportInput, source: string) => {
    const v = numeric(get(p, source));
    if (Number.isNaN(v) || v < 0) errors.push(`${source} must be a valid non-negative number.`);
    else (report as unknown as Record<string, unknown>)[key] = v;
  };
  const rd = asDate(get(p, "ReportingDate"), "");
  const pd = asDate(get(p, "ProductionDate"), "");
  if (!rd) errors.push("ReportingDate is missing or invalid.");
  if (!pd) errors.push("ProductionDate is missing or invalid.");
  report.reportingDate = rd || report.reportingDate;
  report.productionDate = pd || report.productionDate;

  const mappings: [keyof ReportInput, string][] = [
    ["monthlyOrderMtr", "MonthlyOrderMTR"],
    ["monthlyProductionMtr", "MonthlyProductionMTR"],
    ["monthlyProductionKg", "MonthlyProductionKG"],
    ["monthlyProductionRolls", "MonthlyProductionRolls"],
    ["sapConfirmationMtr", "SAPConfirmationMTR"],
    ["dailyProductionMtr", "DailyProductionMTR"],
    ["dailyProductionKg", "DailyProductionKG"],
    ["dailyProductionRolls", "DailyProductionRolls"],
    ["dailyTargetMtr", "DailyTargetMTR"],
    ["columbiaMtr", "ColumbiaMTR"],
    ["columbiaKg", "ColumbiaKG"],
    ["columbiaRolls", "ColumbiaRolls"],
    ["columbiaTargetMtr", "ColumbiaTargetMTR"],
  ];
  mappings.forEach(([key, source]) => assignNum(key, source));
  report.remarks = clean(get(p, "Remarks"));

  const stockRows = sheetRows("Stock");
  if (!stockRows.length) warnings.push("Stock worksheet is missing or empty.");
  report.stocks = STOCK_CATEGORIES.map((category) => {
    const row = stockRows.find((r) => clean(get(r, "Category")).toLowerCase() === category.toLowerCase());
    if (!row) warnings.push(`Stock category "${category}" was not found; values default to zero.`);
    const vals = [numeric(get(row ?? {}, "MTR")), numeric(get(row ?? {}, "KG")), numeric(get(row ?? {}, "Rolls"))];
    if (vals.some(Number.isNaN) || vals.some((v) => v < 0)) errors.push(`Invalid stock quantity for ${category}.`);
    return {
      category: category as StockCategory,
      mtr: Number.isNaN(vals[0]) ? 0 : vals[0],
      kg: Number.isNaN(vals[1]) ? 0 : vals[1],
      rolls: Number.isNaN(vals[2]) ? 0 : vals[2],
    };
  });

  const resRows = sheetRows("Resources");
  const res: Record<string, unknown> = {};
  resRows.forEach((row) => {
    res[clean(get(row, "Field"))] = get(row, "Value");
  });
  const resourceMap: [keyof ReportInput, string][] = [
    ["apmYarnKg", "APM_Yarn_KG"],
    ["sapYarnKg", "SAP_Yarn_KG"],
    ["totalPresent", "TotalPresent"],
    ["totalRequired", "TotalRequired"],
    ["shiftingPresent", "ShiftingPresent"],
    ["shiftingRequired", "ShiftingRequired"],
    ["generalPresent", "GeneralPresent"],
    ["generalRequired", "GeneralRequired"],
    ["leaveCount", "Leave"],
    ["warpingMachines", "WarpingMachines"],
    ["knittingMachines", "KnittingMachines"],
  ];
  resourceMap.forEach(([key, source]) => {
    const v = numeric(res[source]);
    if (Number.isNaN(v) || v < 0) errors.push(`${source} must be a valid non-negative number.`);
    else (report as unknown as Record<string, unknown>)[key] = v;
  });
  if (!wb.Sheets.Production) errors.push('Required worksheet "Production" is missing.');
  if (!wb.Sheets.Stock) warnings.push('Worksheet "Stock" is missing.');
  if (!wb.Sheets.Resources) warnings.push('Worksheet "Resources" is missing.');
  return { report, errors, warnings };
}

/** Export a saved Daily Report as a formula-driven Excel workbook with side-by-side SAP vs APM reconciliation. */
export async function exportReportExcel(r: Report) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Warp Knitting Production Report";
  wb.created = new Date();

  const DARK_CHOC = "FF40372F";
  const TAUPE = "FFA9957B";
  const WARM_BEIGE = "FFD8C3A5";
  const SOFT_IVORY = "FFF7F4EE";
  const LIGHT_BEIGE = "FFEAE0D5";
  const CHARCOAL = "FF333333";
  const IVORY_TXT = "FFFFFFFF";
  const BORDER_CLR = "FFD6CBBF";

  const borderThin: Partial<ExcelJS.Borders> = {
    top: { style: "thin", color: { argb: BORDER_CLR } },
    bottom: { style: "thin", color: { argb: BORDER_CLR } },
    left: { style: "thin", color: { argb: BORDER_CLR } },
    right: { style: "thin", color: { argb: BORDER_CLR } },
  };

  const stockOf = (cat: StockCategory) =>
    r.stocks.find((s) => s.category === cat) ?? { category: cat, mtr: 0, kg: 0, rolls: 0 };

  const phys = stockOf("Physical Greige");
  const sapG = stockOf("SAP Greige");
  const glos = stockOf("Glostom Greige");
  const glosSap = stockOf("Glostom SAP");

  // Sheet 1: Side-by-Side SAP vs APM Reconciliation
  const ws1 = wb.addWorksheet("SAP vs APM Reconciliation", {
    views: [{ state: "frozen", ySplit: 4 }],
  });
  ws1.columns = [
    { width: 36 },
    { width: 10 },
    { width: 18 },
    { width: 18 },
    { width: 22 },
    { width: 14 },
    { width: 16 },
  ];

  ws1.mergeCells("A1:G1");
  const t1 = ws1.getCell("A1");
  t1.value = "WARP KNITTING — SIDE-BY-SIDE SAP VS APM RECONCILIATION";
  t1.font = { name: "Calibri", size: 13, bold: true, color: { argb: IVORY_TXT } };
  t1.fill = { type: "pattern", pattern: "solid", fgColor: { argb: DARK_CHOC } };
  t1.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws1.getRow(1).height = 28;

  ws1.mergeCells("A2:G2");
  const s1 = ws1.getCell("A2");
  s1.value = `Reporting Date: ${r.reportingDate}   |   Production Date: ${r.productionDate}   |   Status: ${r.status.toUpperCase()}`;
  s1.font = { name: "Calibri", size: 10, color: { argb: CHARCOAL } };
  s1.fill = { type: "pattern", pattern: "solid", fgColor: { argb: WARM_BEIGE } };
  s1.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws1.getRow(2).height = 20;

  const hRow = ws1.getRow(4);
  hRow.values = ["Comparison Metric", "Unit", "APM / Physical", "SAP", "Difference (APM - SAP)", "Variance %", "Status"];
  hRow.height = 24;
  hRow.eachCell((cell) => {
    cell.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: IVORY_TXT } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TAUPE } };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = borderThin;
  });

  const pairs: Array<[string, string, number, number, string]> = [
    ["Monthly Production vs SAP Production", "MTR", r.monthlyProductionMtr, r.sapConfirmationMtr, "#,##0"],
    ["Physical Greige vs SAP Greige", "MTR", phys.mtr, sapG.mtr, "#,##0"],
    ["Physical Greige vs SAP Greige", "Rolls", phys.rolls, sapG.rolls, "#,##0"],
    ["Glostom Greige vs Glostom SAP", "MTR", glos.mtr, glosSap.mtr, "#,##0"],
    ["Glostom Greige vs Glostom SAP", "Rolls", glos.rolls, glosSap.rolls, "#,##0"],
    ["Yarn Stock (APM vs SAP)", "KG", r.apmYarnKg, r.sapYarnKg, "#,##0.00"],
  ];

  pairs.forEach(([metric, unit, apm, sap, numFmt], idx) => {
    const rowIdx = 5 + idx;
    const row = ws1.getRow(rowIdx);
    row.height = 21;
    row.getCell(1).value = metric;
    row.getCell(2).value = unit;
    row.getCell(3).value = apm;
    row.getCell(4).value = sap;
    row.getCell(5).value = { formula: `C${rowIdx}-D${rowIdx}` };
    row.getCell(6).value = { formula: `IFERROR((C${rowIdx}-D${rowIdx})/D${rowIdx},0)` };
    row.getCell(7).value = { formula: `IF(ABS(E${rowIdx})<0.01,"Matched",IF(E${rowIdx}>0,"APM Higher","SAP Higher"))` };

    const bg = idx % 2 === 0 ? SOFT_IVORY : LIGHT_BEIGE;
    row.eachCell((cell, col) => {
      cell.font = { name: "Calibri", size: 10.5, bold: col === 5, color: { argb: CHARCOAL } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } };
      cell.border = borderThin;
      cell.alignment = { vertical: "middle", horizontal: col >= 3 && col <= 6 ? "right" : col === 2 || col === 7 ? "center" : "left" };
    });
    row.getCell(3).numFmt = numFmt;
    row.getCell(4).numFmt = numFmt;
    row.getCell(5).numFmt = `+${numFmt};-${numFmt};0`;
    row.getCell(6).numFmt = "0.0%";
  });

  // Sheet 2: Full Production, Stock (including APM & SAP Yarn Stock) & Resources
  const ws2 = wb.addWorksheet("Production & Resources");
  ws2.columns = [{ width: 34 }, { width: 18 }, { width: 18 }, { width: 18 }];
  ws2.addRow(["WARP KNITTING DAILY REPORT DETAILS", "", "", ""]);
  ws2.mergeCells("A1:D1");
  ws2.getCell("A1").font = { name: "Calibri", size: 12, bold: true, color: { argb: IVORY_TXT } };
  ws2.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: DARK_CHOC } };
  ws2.getRow(1).height = 24;

  ws2.addRow(["Production KPI", "Value", "Target / Order", "Achievement %"]);
  ws2.getRow(2).eachCell((c) => {
    c.font = { name: "Calibri", size: 10, bold: true, color: { argb: IVORY_TXT } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TAUPE } };
  });

  ws2.addRow(["Monthly Order (MTR)", r.monthlyOrderMtr, "MTR", ""]);
  ws2.addRow(["Monthly Production (APM MTR)", r.monthlyProductionMtr, r.monthlyOrderMtr, { formula: "IFERROR(B4/C4,0)" }]);
  ws2.addRow(["Monthly Achievement % (APM / Order)", { formula: "IFERROR(B4/B3,0)" }, "", ""]);
  ws2.addRow(["SAP Confirmation (MTR)", r.sapConfirmationMtr, r.monthlyOrderMtr, { formula: "IFERROR(B6/C6,0)" }]);
  ws2.addRow(["Daily Production (MTR)", r.dailyProductionMtr, r.dailyTargetMtr, { formula: "IFERROR(B7/C7,0)" }]);
  ws2.addRow(["Columbia Production (MTR)", r.columbiaMtr, r.columbiaTargetMtr, { formula: "IFERROR(B8/C8,0)" }]);
  ws2.getCell("B5").numFmt = "0.0%";
  ws2.getCell("D4").numFmt = "0.0%";
  ws2.getCell("D6").numFmt = "0.0%";
  ws2.getCell("D7").numFmt = "0.0%";
  ws2.getCell("D8").numFmt = "0.0%";

  ws2.addRow([]);
  const stockHdr = ws2.addRow(["Stock Category", "MTR", "KG", "Rolls"]);
  stockHdr.eachCell((c) => {
    c.font = { name: "Calibri", size: 10, bold: true, color: { argb: IVORY_TXT } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TAUPE } };
  });
  r.stocks.forEach((s) => ws2.addRow([s.category, s.mtr, s.kg, s.rolls]));
  ws2.addRow(["APM Yarn Stock", "", r.apmYarnKg, ""]);
  ws2.addRow(["SAP Yarn Stock", "", r.sapYarnKg, ""]);

  ws2.addRow([]);
  const resHdr = ws2.addRow(["Resource", "Present / Value", "Required", ""]);
  resHdr.eachCell((c) => {
    c.font = { name: "Calibri", size: 10, bold: true, color: { argb: IVORY_TXT } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TAUPE } };
  });
  ws2.addRow(["Total Manpower", r.totalPresent, r.totalRequired, ""]);
  ws2.addRow(["Shifting", r.shiftingPresent, r.shiftingRequired, ""]);
  ws2.addRow(["General", r.generalPresent, r.generalRequired, ""]);
  ws2.addRow(["Leave", r.leaveCount, "", ""]);
  ws2.addRow(["Warping Machines", r.warpingMachines, "", ""]);
  ws2.addRow(["Knitting Machines", r.knittingMachines, "", ""]);

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `warp-knitting-sap-vs-apm-${r.reportingDate}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}
