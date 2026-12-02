// Re-implementation of the formulas that sit in the workbook's Sheet1 table and the
// Production upload / PO->KO / Production PDAY sheets.
import type { PoKoRow, RateRow, RollRow } from "./types.ts";

/** Sheet1!A  =MID(E,FIND("BAR",E)-1,FIND("G",E,FIND("BAR",E))-FIND("BAR",E)+3), then TRIMmed (Orders!H). */
export function barGaugeFromDescription(desc: string): string {
  const i = desc.indexOf("BAR");
  if (i < 1) return "";
  const g = desc.indexOf("G", i);
  if (g < 0) return "";
  const start = i - 1;
  const len = g - i + 3;
  return desc.substring(start, start + len).trim();
}

/** Sheet1!C = first three space-separated tokens joined by "-" (e.g. "10001 0 0 ..." -> "10001-0-0"). */
export function greigeFromDescription(desc: string): string {
  const a = desc.indexOf(" ");
  if (a < 0) return "";
  const b = desc.indexOf(" ", a + 1);
  if (b < 0) return "";
  const c = desc.indexOf(" ", b + 1);
  if (c < 0) return "";
  return desc.substring(0, c).split(" ").join("-");
}

export function gaugeOf(barGauge: string): string {
  const t = barGauge.trim();
  return t === "" ? "" : t.slice(-3);
}

export function barOf(barGauge: string): string {
  const t = barGauge.trim();
  const i = t.indexOf("BAR");
  return i < 0 ? "" : t.substring(0, i + 3);
}

/** Production PDAY!C = (Mtr/Day / 24) * 16  - the meters produced in a 16 hour day. */
export function rate16(mtrPerDay: number): number {
  return (mtrPerDay / 24) * 16;
}

export function buildRateMap(rows: RateRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = r.greigeId.trim().toUpperCase();
    if (k !== "" && !m.has(k)) m.set(k, rate16(r.mtrPerDay)); // XLOOKUP returns the first match
  }
  return m;
}

export function buildPoKoMap(rows: PoKoRow[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of rows) {
    const k = normKey(r.legacyNo);
    if (k !== "" && !m.has(k)) m.set(k, normKey(r.poNumber));
  }
  return m;
}

/** Numbers and numeric text must compare equal (7659 == "7659"). */
export function normKey(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  const s = String(v).trim();
  if (/^-?\d+(\.0+)?$/.test(s)) return String(Number(s));
  return s;
}

/** "1 day 8 hours" exactly like Sheet1!H =INT(G/F)&" day "&ROUND(MOD(G/F,1)*16,0)&" hours". */
export function dayRequiredText(qty: number, rate: number, hoursPerDay: number): string {
  const x = qty / rate;
  const days = Math.floor(x);
  const frac = x - days;
  const hours = Math.round(frac * hoursPerDay); // Excel ROUND = half away from zero (values are >= 0)
  return `${days} day ${hours} hours`;
}

/** Orders!L parse of the text above back into hours. */
export function hoursFromDayText(text: string, hoursPerDay: number): number | null {
  const m = /^(\d+)\s+day\s+(\d+)\s+hours?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * hoursPerDay + Number(m[2]);
}

/** Orders!T =SUMIF(Production upload!AU:AU, PO, Production upload!Q:Q): metres confirmed per PO. */
export function resolveRolls(
  rolls: Array<{ rollId: string; knitOrder: string; mtrs: number; kg: number; machineNo: number | null; prodDate: string | null; poOverride?: string }>,
  poKo: Map<string, string>
): RollRow[] {
  return rolls.map(r => {
    const mapped = poKo.get(normKey(r.knitOrder)) ?? "";
    return {
      rollId: r.rollId,
      knitOrder: normKey(r.knitOrder),
      poNumber: mapped !== "" ? mapped : r.poOverride ? normKey(r.poOverride) : "",
      mtrs: r.mtrs,
      kg: r.kg,
      machineNo: r.machineNo,
      prodDate: r.prodDate
    };
  });
}

export function confirmedByPo(rolls: RollRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rolls) {
    if (r.poNumber === "") continue;
    m.set(r.poNumber, (m.get(r.poNumber) ?? 0) + (Number.isFinite(r.mtrs) ? r.mtrs : 0));
  }
  return m;
}

/** The machine that produced most metres of each PO (used to lock in-progress/completed orders to their real machine). */
export function dominantMachineByPo(rolls: RollRow[]): Map<string, number> {
  const perPo = new Map<string, Map<number, number>>();
  for (const r of rolls) {
    if (r.poNumber === "" || r.machineNo === null) continue;
    let m = perPo.get(r.poNumber);
    if (!m) { m = new Map<number, number>(); perPo.set(r.poNumber, m); }
    m.set(r.machineNo, (m.get(r.machineNo) ?? 0) + (Number.isFinite(r.mtrs) ? r.mtrs : 0));
  }
  const out = new Map<number, number>() as unknown as Map<string, number>;
  perPo.forEach((m, po) => {
    let best = -1, bestV = -Infinity;
    m.forEach((v, machine) => { if (v > bestV) { bestV = v; best = machine; } });
    if (best >= 0) out.set(po, best);
  });
  return out;
}
