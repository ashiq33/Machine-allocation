# Warp Knitting - Production Planning, Machine Allocation & Daily Reporting

React + TypeScript + Vite + Tailwind + Supabase (Auth + PostgreSQL) + Vercel.

This project is the original *Warp Knitting daily production report* app **extended** with a complete production-planning module that reproduces
your Excel workbook (`Machine_Allocation_Plan.xlsx`): monthly Excel upload, automatic machine allocation, manual machine changes with automatic recalculation,
Gantt scheduling, dashboard, history, reports and Excel export. The daily-report pages still work and are in the sidebar under **DAILY REPORTS**.

> **Read this first - what was and was not verified**
> The tools used to build this package had **no internet access**, so `npm install`, `npm run build`, Supabase and Vercel could **not** be run here.
> What *was* verified: the allocation engine reproduces your workbook exactly (`npm test`, see `docs/EXCEL_LOGIC.md`), and the TypeScript was type-checked
> (strict mode) against stand-in typings. You must run `npm install` and `npm run build` once on your computer (steps below). That also creates
> `package-lock.json`, which could not be generated offline - commit it. If the build prints an error, send me the exact text and I will fix it.

---------------------------------------------------------------------------------------------------

## 1. How the app is organised (architecture)

```
src/
  App.tsx                      routes, login, roles (daily-report pages are still here)
  components.tsx               the fixed, collapsible LEFT SIDEBAR (Shell) + role-based menu
  planning/                    NEW planning module (screens)
    PlanContext.tsx            the "brain" of the screens: open plan, change machine, undo, save, confirm
    ui.tsx, GanttChart.tsx     shared pieces (cards, machine dropdown, Gantt drawing)
    pages/                     Dashboard, Planning, Gantt, Machines, Upload, Allocation, History, Reports, Data, Settings
    planning.css               the design (alabaster #F7F6F2, forest teal #0F3D3E, white cards)
  lib/planning/                NEW pure logic - no React, easy to test
    engine.ts                  the allocation algorithm = your Excel Engine/Allocation/Machine Load sheets
    derive.ts                  Excel formulas for bar&gauge, greige, rate, confirmed qty
    plan.ts                    plan model, manual change, reorder, Gantt data, validation
    parse.ts                   Excel upload reading + validation
    db.ts                      Supabase storage (falls back to browser storage if Supabase is not configured)
    export.ts                  Excel export (with formulas), Gantt PNG / PDF
supabase/schema.sql            ALL database tables, security rules (RLS) and the save function
test/                          parity test against your workbook
docs/EXCEL_LOGIC.md            which Excel formula became which code
```

## 2. Which Excel sheet is which (please check)

Your instructions called the order sheet "Production upload" and the progress sheet "Production PDAY". In the workbook you gave me they are different:

| In your workbook | Contains | App name |
|---|---|---|
| `Sheet1` (table) | Material Code, Production Order, Material Description, Order Qty | **Orders** (what you call "Production upload": PO Number, Description, Order Quantity) |
| `Production PDAY` | GrgProduct, Mtr/Day, MTR/16HR (rates) | **Rates** - needed to turn quantity into machine hours |
| `Production upload` (emoji name) | One row per produced roll: KnitOrder, Mtrs, KnitMachine... | **Production progress** (confirmations) |
| `PO->KO` | Legacy No. (= KnitOrder) -> Production Ord. | **PO / Knit-Order map** |

The upload screen recognises sheets by their **column headers**, not their names, so either naming works, and you can upload the whole workbook, only the orders, or
orders + rates, or an updated progress file for an existing month. **Please confirm this reading is what you meant.**

## 3. Run it on your computer (step by step)

You need [Node.js](https://nodejs.org) 22 or newer (`node -v`) and Git.

```bash
# 1. open a terminal in the project folder (the one that contains package.json)
cd warp-knitting-planning

# 2. install the packages (this also creates package-lock.json)
npm install

# 3. check the allocation logic against your Excel workbook (optional but recommended)
npm test

# 4. start the app
npm run dev
```
Open the address it prints (usually http://localhost:5173). **Without Supabase variables the app runs in "local preview" mode** (data stored in your browser only,
role switch at the top right). For real use, connect Supabase as below.

Check the production build before deploying:
```bash
npm run build
```

## 4. Connect Supabase (one time)

1. Create a project at https://supabase.com.
2. **SQL Editor -> New query**, paste the **whole** of `supabase/schema.sql`, press **Run**. (It is safe to run again later.) This creates the daily-report tables
   *and* the planning tables: `profiles, machine_master, monthly_plans, production_uploads, production_orders, machine_allocations, production_confirmations,
   allocation_history, plan_snapshots, machine_downtime`, the Row Level Security rules and the function `save_plan_state` (saves a plan in one transaction).
   The 19 machines of your workbook are inserted automatically, in the workbook's order.
3. **Authentication -> Users -> Add user** (email + password) for every person.
4. Give roles: open `supabase/assign_known_roles.sql`, change the e-mail addresses, run it. Or after the first admin exists, use **Settings -> Users and roles** in the app.
5. Project Settings -> API (Data API): copy the **Project URL** and the **anon public** key.
6. Create the file `.env.local` next to `package.json` (copy `.env.example`):
```
VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJ...
```
Restart `npm run dev`. **Never** use or paste the `service_role` key anywhere in this project.

### Roles
| | Admin | Boss | User |
|---|---|---|---|
| Dashboard, Gantt, Allocation Results, History | yes | yes | yes (own plans) |
| Upload Excel / CONFIRM plan | yes | no | yes |
| Change machines, dates, priority, reorder | yes | yes | yes (own plans only) |
| Reports + Excel export | yes | yes | no |
| Machine master, users, downtime, settings | yes (downtime also boss) | no | no |
These rules are enforced by the database (RLS), not only by hiding buttons.

## 5. Deploy: GitHub -> Vercel

```bash
git init
git add .
git commit -m "Warp knitting planning app"
git branch -M main
git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
git push -u origin main
```
Then on https://vercel.com: **Add New -> Project -> import the GitHub repo**. Framework: Vite (auto). Build command `npm run build`, output `dist`.
Add the two **Environment Variables** `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, press **Deploy**. `vercel.json` already makes page refresh work on every route.
Finally in Supabase **Authentication -> URL Configuration** add your Vercel address as the Site URL.

## 6. Using the planning module

1. **Production Upload** - drop the Excel file(s). Read the validation list (errors block CONFIRM; every problem is listed, none are dropped silently; download the CSV
   report). Pick the plan month and press **CONFIRM and allocate**. The plan is calculated and saved.
2. **Allocation Results** - summary cards, searchable/sortable table, machine dropdown per order ("Action"), machine-wise summary of all 19 machines, **Export to Excel**.
3. **Machine Allocation** - one card per machine with its jobs in running order; move jobs, run earlier/later, set available days.
4. **Gantt Chart** (under Production Planning) - daily/weekly/monthly, zoom, filters, today line, bars with progress, downtime, conflicts. Click a bar to change machine,
   dates, priority or order. PNG/PDF export.
5. **Save changes / Undo / Reset to automatic / Recalculate** are on the pages that edit. Manual changes never overwrite the uploaded data and are shown as MANUAL (with the
   automatic machine next to them). Saving writes the plan, a schedule snapshot and an audit line to Supabase.
6. **Production History** - open earlier months, audit trail of machine changes, saved schedules compared with now, original uploads.
7. **Reports**, **Excel Upload / Data Management** (replace rates / progress / PO-KO map; see unmatched rolls and missing rates), **Settings** (machine master, users).

Updating production progress during the month: upload the new progress file on **Production Upload** (the file has no orders, so it updates the month's existing plan).
Orders that reach their quantity become *Completed* and disappear from their machine, exactly like in the workbook.

## 7. Decisions you should know about

* **Machines that already produced a PO stay on that machine.** In your workbook you type that machine in column U. The app does it automatically from the roll data (your 51 typed
  locks match the app's choice exactly). Switch it off in Production Planning if you do not want it.
* **Bar count is ignored** (2BAR orders may run on any 28G machine) - as you confirmed. Setting `Machine match level` to BAR+GAUGE enables the bar rule.
* **Hours/day 16, 26 days, no efficiency factor, Friday off, finish by month end** are the settings in your workbook; all editable on the Production Planning page.
* **"Completed" = remaining 50 m or less** (rule in your workbook's `Orders!W`).
* Rate lookup trims spaces and ignores upper/lower case (Excel's XLOOKUP ignores case); this can only match *more* rows than Excel.
* Duplicate roll IDs are warned about but counted, like `SUMIF` does in Excel.
* Excel export uses ExcelJS: colours, widths and live formulas (totals, utilization, remaining). Gantt sheet cells are coloured per day.
* The Gantt shows the remaining run of each order as planned by the workbook logic. Completed orders are drawn with their actual production dates (first to last roll).
  Dragging bars with the mouse is not implemented; use the side panel (dates/machine/priority/earlier/later).
* Manual start/end dates are stored as overrides and flagged when jobs overlap or hit downtime; the workbook itself has no date overrides, so they do not change loads.

* **Nothing about capacity blocks you.** Overloaded machines, orders finishing after month end, unallocated orders and "working days differ from available days" are
  **warnings**; CONFIRM always works. Afterwards you can add machine time (available days per machine on *Machine Allocation*, or the default on *Production Planning*),
  move orders, or change the month window. Only data that cannot be processed at all (unreadable file, no order sheet, duplicate PO numbers, no rate table) stops an upload.
* **Holidays:** on *Production Planning -> Holidays and days off* add single days or ranges (Eid, public holidays). No job is scheduled on them, the Gantt shades them, and the
  calendar working-day count is updated. Tick "Set available days automatically from the calendar" or press "Use N calendar days"; or type any number of days yourself.

## 8. Known limits / honest notes
* Not run here: `npm install`, `npm run build`, real Supabase calls, Vercel deployment, browser UI testing. The 12 tests you listed were covered as follows:
  engine/parity, machine change, incompatible machine, recalculation, reorder, validation, history and export logic by automated tests; UI, refresh/logout persistence, role
  permissions in a real Supabase project, Excel export download and Vercel deployment must be checked by you with the checklist below.
* The model supports up to 100 order rows per upload for the Excel-sheet equivalence; the app itself has no such limit.
* `xlsx` (SheetJS 0.18.5) is the library already used by the project; it is fine for this internal tool.

### Test checklist (do once after deploying)
1. Upload the original workbook -> orders/rates/progress detected, 96 POs, no errors.
2. Upload only the orders sheet -> works using stored rates.
3. Upload orders + rates + progress -> completed/in-progress counts appear.
4. Compare Allocation Results with the Excel `Allocation` sheet (machine, sequence, dates).
5. Change a machine in the Action column -> utilization of both machines changes; Save; refresh the browser -> change still there.
6. Pick a 32G or 22G machine for a 28G order -> red warning, nothing changes.
7. Undo, Reset to automatic.
8. Sign out and in again; open Production History.
9. Log in as Boss (cannot upload/confirm) and User (cannot see other users' plans).
10. Export to Excel; compare with the workbook.
