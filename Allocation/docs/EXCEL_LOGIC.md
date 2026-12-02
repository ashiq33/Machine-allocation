# Excel workbook logic -> code map

The allocation in this app is a line-by-line port of the supplied workbook (`Machine_Allocation_Plan.xlsx`).
Nothing was re-invented. Each workbook sheet/formula and the TypeScript that reproduces it:

| Workbook location | What it does | Code |
|---|---|---|
| `Sheet1!A` (Bar & Gauge) `=MID(E,FIND("BAR",E)-1, FIND("G",E,FIND("BAR",E))-FIND("BAR",E)+3)` | Takes e.g. `2BAR 28G` out of the material description | `derive.ts` `barGaugeFromDescription` |
| `Sheet1!C` (Greige ID) first three space-separated words joined with `-` | `10001 0 0 ...` -> `10001-0-0` | `derive.ts` `greigeFromDescription` |
| `Production PDAY!C` `=B/24*16` | Metres per 16-hour day from Mtr/Day | `derive.ts` `rate16`, `buildRateMap` |
| `Sheet1!F` `XLOOKUP(Greige, PDAY!A:A, PDAY!C:C)` | Rate of the order | `plan.ts` `buildInputs` |
| `Sheet1!H` `INT(G/F)&" day "&ROUND(MOD(G/F,1)*16,0)&" hours"` | "Day Required" text | `derive.ts` `dayRequiredText` |
| `Orders!L`, `Orders!M` | Hours parsed back from that text, cross-check within 1 h | `engine.ts` (hoursCheck) |
| `Production upload!AU` `XLOOKUP(KnitOrder, PO->KO!A:A, PO->KO!D:D)` | PO of each production roll | `derive.ts` `buildPoKoMap`, `resolveRolls` |
| `Orders!T` `SUMIF(Production upload!AU:AU, PO, Production upload!Q:Q)` | Confirmed production per PO | `derive.ts` `confirmedByPo` |
| `Orders!U` (typed machine) | Machine the order is locked to | `plan.ts` `buildInputs` (auto-lock from the machine that produced it, or the user's manual change) |
| `Orders!V` `MAX(0, F-T)` | Remaining quantity | `engine.ts` |
| `Orders!W` status (remaining <= 50 m = Completed, produced > 0 = In progress) | Order status | `engine.ts` (`completedToleranceM`, default 50) |
| `Orders!K` `V/E*16` | Run hours of the remaining quantity | `engine.ts` (`runHours`) |
| `Orders!Q` Allocatable | Not completed, gauge known, hours known, a machine of that gauge exists | `engine.ts` |
| `Orders!R`, `Orders!S` sort key and rank: in-progress first, then Priority, then Due date, then file order | Processing order | `engine.ts` (`key`, `rank`) |
| `Engine` blocks A/B/C | For each order: eligible machines of the same gauge; score = running load - stickiness credit if that machine ran the same material last; a locked machine wins (-1,000,000); lowest score wins, first machine wins ties; update load and last material | `engine.ts` main loop |
| `Allocation!O..T` | Sequence on machine, start/end hours, changeover | `engine.ts` |
| `Allocation!R,S` `WORKDAY.INTL(start-1, INT(startH/16)+1, code)` / `ROUNDUP(endH/16)` | Planned start and end dates | `dates.ts` `workdayIntl`, `engine.ts` |
| `Allocation!Y` / `Machine Load!N` | Finishes within month? | `engine.ts` |
| `Machines!G` `(days override or default) * 16 * (efficiency override or default)` | Machine capacity | `engine.ts` `machineCapacity` |
| `Machine Load` sheet | Orders, qty, load, utilization, OVERLOAD / NEAR LIMIT / IDLE, idle, changeovers, last finish | `engine.ts` `machineLoad` |
| `Machine Load` rows 29-32 (demand vs capacity by gauge) | Gauge summary | `engine.ts` `gaugeSummary` |
| `Validation` sheet | Data checks | `plan.ts` `validatePlan`, `parse.ts` |
| `Parameters` sheet | Settings | `types.ts` `PlanParams`, Planning page |

## Manual machine change = typing a machine in `Orders!U`
Choosing a machine in the app does exactly that: the order is locked to the machine and the engine runs again, so loads,
sequence and dates of **every** machine are recalculated like in Excel. The optional "Keep other orders fixed" box first locks all other orders to
where they are now, so only the chosen order moves. The automatic result (no manual locks) is always computed separately, so
"Reset to automatic" and the AUTO/MANUAL markers are exact.

## How parity was tested
`npm test` runs `test/parity.test.ts`. It feeds the engine the raw inputs of the workbook (descriptions, quantities, rates, PO-KO map, production rolls,
machines, parameters) and compares **every** result with what Excel calculated: bar/gauge, greige, rate, day text, confirmed quantity, derived machine
locks, status, rank, assigned machine, start/end hours, sequence, dates, changeovers, within-month flag, all 19 machine-load rows and the gauge summary.
A second scenario (manual machines cleared, weekend code 17, priority and due-date inputs) is compared with the workbook recalculated by LibreOffice.


## Added: per-machine operating hours (24 h / 16 h)
| Workbook | Web app |
|---|---|
| `Machines!G` capacity = days x **16** x efficiency | days x **machine hours (24 or 16, default 16)** x efficiency |
| Run hours `Orders!K = qty / (m per 16 h day) x 16` (real clock hours) | unchanged |
| `Allocation!R,S` dates from `hours / 16` | dates from `hours / machine hours` |
| Engine score = running load (hours) | running load x (16 / machine hours); identical for machines on the default 16 h |

With every machine on the default the results equal the workbook (verified by `npm test`). Capacity in meters = `Mtr/Day x hours / 24` per day of the machine.
