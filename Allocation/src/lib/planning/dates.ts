// Date helpers. All dates are ISO "YYYY-MM-DD" strings and all arithmetic is done in UTC,
// so results never depend on the viewer's time zone (important for WORKDAY.INTL parity).

const MS_DAY = 86400000;

export function isoToDays(iso: string): number {
  const p = iso.slice(0, 10).split("-");
  return Math.round(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) / MS_DAY);
}

export function daysToIso(days: number): string {
  const d = new Date(days * MS_DAY);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

export function addDaysIso(iso: string, n: number): string {
  return daysToIso(isoToDays(iso) + n);
}

/** Day of week, 0 = Sunday ... 6 = Saturday. */
export function dayOfWeek(iso: string): number {
  return (((isoToDays(iso) + 4) % 7) + 7) % 7;
}

/** Excel serial number (used for the due-date part of the workbook sort key). */
export function excelSerial(iso: string): number {
  return isoToDays(iso) + 25569;
}

/** Weekend flags indexed by day of week (0 = Sunday) for a WORKDAY.INTL weekend code. */
export function weekendFlags(code: number): boolean[] {
  const f = [false, false, false, false, false, false, false];
  const pairs: Record<number, number[]> = {
    1: [6, 0], 2: [0, 1], 3: [1, 2], 4: [2, 3], 5: [3, 4], 6: [4, 5], 7: [5, 6],
    11: [0], 12: [1], 13: [2], 14: [3], 15: [4], 16: [5], 17: [6]
  };
  const days = pairs[code] ?? [0];
  for (const d of days) f[d] = true;
  return f;
}

/** A working day is not a weekly day off and not in the holiday list. */
export function isWorkingDay(iso: string, code: number, holidays?: string[]): boolean {
  if (weekendFlags(code)[dayOfWeek(iso)]) return false;
  return !(holidays && holidays.indexOf(iso) >= 0);
}

/** Excel WORKDAY.INTL(start, n, code) for n >= 0 (start itself is not counted). */
export function workdayIntl(startIso: string, n: number, code: number, holidays?: string[]): string {
  const flags = weekendFlags(code);
  const hol = new Set<number>((holidays ?? []).map(isoToDays));
  let d = isoToDays(startIso);
  let count = 0;
  let guard = 0;
  while (count < n && guard < 100000) {
    d += 1;
    guard += 1;
    if (!flags[(((d + 4) % 7) + 7) % 7] && !hol.has(d)) count += 1;
  }
  return daysToIso(d);
}

/** Excel NETWORKDAYS.INTL(start, end, code) (both ends included). */
export function networkDaysIntl(startIso: string, endIso: string, code: number, holidays?: string[]): number {
  const flags = weekendFlags(code);
  const hol = new Set<number>((holidays ?? []).map(isoToDays));
  const a = isoToDays(startIso);
  const b = isoToDays(endIso);
  let n = 0;
  for (let d = a; d <= b; d++) if (!flags[(((d + 4) % 7) + 7) % 7] && !hol.has(d)) n += 1;
  return n;
}

/** "11/17/2026" (US text as exported by the factory system) or ISO or Excel serial -> ISO. */
export function parseLooseDate(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" && isFinite(v)) {
    if (v > 20000 && v < 80000) return daysToIso(Math.round(v) - 25569);
    return null;
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return null;
}

export function monthStartIso(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

export function monthEndIso(iso: string): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  return daysToIso(Math.round(Date.UTC(y, m, 0) / MS_DAY));
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
