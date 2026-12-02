# Database audit (Supabase / PostgreSQL)

| Area | Finding | Action (migration 002) |
|---|---|---|
| `monthly_plans` unique (plan_month, version) | Correct constraint; the application chose the number | Number is chosen in `save_plan_state` under `pg_advisory_xact_lock(month)`; constraint kept |
| Repeated submits | None protected | `client_request_id` (unique, partial index) makes a retry return the same plan |
| Lost updates | None protected | `row_version`, checked with `FOR UPDATE`; stale saves raise CONFLICT |
| `production_orders` | Re-created on every save; unique (plan_id, line_no) clashed when lines changed | Upsert on unique (plan_id, po_number); line_no unique key dropped (plain index instead); `source` column (upload / manual) |
| Allocations | Joined by line number | Joined by PO number; replaced in the same transaction (derived data) |
| Manual production | Not stored | `manual_confirmations` (client-generated uuid, RLS) |
| Uploads / history | A retried save could insert twice | `client_id` + unique partial indexes, `ON CONFLICT DO NOTHING` |
| Foreign keys | plan -> uploads / orders / allocations / confirmations / history / snapshots all `ON DELETE CASCADE`; machine numbers reference `machine_master` | unchanged |
| Indexes added | `monthly_plans(created_by)`, `(plan_month,status)`, `production_orders(plan_id,line_no)`, `(plan_id,locked_machine_no)`, `machine_allocations(order_id)`, `manual_confirmations(plan_id,po_number)` | |
| RLS | Enabled on every table; plans visible to admin/boss or their creator; no DELETE policy on plans, history cannot be edited | unchanged; the save function is SECURITY DEFINER **with explicit role / ownership checks** (admin/user create, admin/boss edit any, user own plans only, boss cannot confirm or upload). RLS is not disabled. |
| Keys | Only the public anon key is used in the browser | unchanged - never put the service_role key in the app |
