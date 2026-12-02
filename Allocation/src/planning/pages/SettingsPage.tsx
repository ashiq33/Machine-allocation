import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Plus, Save } from "lucide-react";
import { usePlan } from "../PlanContext";
import { Title } from "../ui";
import type { MachineDef } from "../../lib/planning/types";
import type { ProfileRow } from "../../lib/planning/db";
import { listProfiles, updateProfileRole } from "../../lib/planning/db";
import { barOf, gaugeOf } from "../../lib/planning/derive";
import { isSupabaseConfigured } from "../../lib/supabase";

export default function PlanSettings({ legacy }: { legacy: ReactNode }) {
  const { machines, saveMachines, canManageMachines, canManageUsers, setNotice, userId, usersEditAll, setUsersEditAll } = usePlan();
  const [list, setList] = useState<MachineDef[]>(machines);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setList(machines); }, [machines]);
  useEffect(() => {
    if (!canManageUsers || !isSupabaseConfigured) return;
    void listProfiles().then(setProfiles).catch(e => setNotice({ kind: "error", text: String(e instanceof Error ? e.message : e) }));
  }, [canManageUsers, setNotice]);

  const edit = (no: number, patch: Partial<MachineDef>) => setList(l => l.map(m => (m.machineNo === no ? { ...m, ...patch } : m)));
  const add = () => {
    const no = Math.max(1100, ...list.map(m => m.machineNo)) + 1;
    setList(l => [...l, { machineNo: no, group: "3BAR 28G", gauge: "28G", bar: "3BAR", availDays: null, efficiency: null, active: true, workingHours: null, sortOrder: l.length + 1 }]);
  };
  const problems: string[] = [];
  list.forEach(m => { if (!/^\d+BAR \d{2}G$/.test(m.group.trim())) problems.push(`Machine ${m.machineNo}: Bar & Gauge must look like "2BAR 28G".`); });
  if (new Set(list.map(m => m.machineNo)).size !== list.length) problems.push("Duplicate machine numbers.");
  const count = (g: string) => list.filter(m => m.active && gaugeOf(m.group) === g).length;

  const save = async () => {
    if (problems.length) { setNotice({ kind: "error", text: problems[0] }); return; }
    setSaving(true);
    await saveMachines(list.map((m, i) => ({ ...m, group: m.group.trim(), gauge: gaugeOf(m.group), bar: barOf(m.group), sortOrder: i + 1 })));
    setSaving(false);
  };
  const setRole = async (p: ProfileRow, role: ProfileRow["role"]) => {
    if (p.id === userId && role !== "admin" && !window.confirm("You are about to remove your own admin access. Continue?")) return;
    try { await updateProfileRole(p.id, role); setProfiles(ps => ps.map(x => (x.id === p.id ? { ...x, role } : x))); setNotice({ kind: "success", text: `Role updated for ${p.email ?? p.id}.` }); }
    catch (e) { setNotice({ kind: "error", text: String(e instanceof Error ? e.message : e) }); }
  };

  return <>
    <Title title="Settings" subtitle="Machine master, user roles and application configuration." />
    <div className="pl-card" style={{ marginBottom: 16 }}>
      <div className="pl-toolbar" style={{ marginBottom: 6 }}><h3 style={{ margin: 0 }}>Machine master</h3><span className="grow" />
        <span className="pl-pill blue">{list.filter(m => m.active).length} active</span><span className="pl-pill grey">28G: {count("28G")}</span><span className="pl-pill grey">32G: {count("32G")}</span><span className="pl-pill grey">22G: {count("22G")}</span>
        {canManageMachines && <><button className="pl-btn small" onClick={add}><Plus size={14} />Add machine</button><button className="pl-btn small primary" disabled={saving || problems.length > 0} onClick={() => void save()}><Save size={14} />Save machines</button></>}
      </div>
      <p className="pl-sub-t">The order of this list is the machine order of the Excel workbook. It decides which machine wins a tie, so keep it unless the workbook's list changes. New plans use this list; a plan keeps the list it was created with.</p>
      {problems.map((p, i) => <div key={i} className="pl-notice error">{p}</div>)}
      <div className="pl-tablewrap" style={{ maxHeight: 480 }}><table className="pl-table"><thead><tr><th>#</th><th>Machine No.</th><th>Bar &amp; Gauge</th><th>Gauge</th><th>Operating hours / day</th><th>Available days override</th><th>Efficiency override (%)</th><th>Active</th></tr></thead>
        <tbody>{list.map((m, i) => <tr key={m.machineNo}><td>{i + 1}</td><td><b>{m.machineNo}</b></td>
          <td><input className="pl-input" disabled={!canManageMachines} value={m.group} onChange={e => edit(m.machineNo, { group: e.target.value, gauge: gaugeOf(e.target.value), bar: barOf(e.target.value) })} style={{ width: 120 }} /></td><td>{gaugeOf(m.group)}</td>
          <td><select className="pl-select" disabled={!canManageMachines} value={m.workingHours ?? ""} onChange={e => edit(m.machineNo, { workingHours: e.target.value === "" ? null : Number(e.target.value) === 24 ? 24 : 16 })} title="24 Hours or 16 Hours per day. Not configured = the plan default (16 h)"><option value="">Default (16 h)</option><option value="16">16 Hours</option><option value="24">24 Hours</option></select></td>
          <td><input className="pl-input" type="number" disabled={!canManageMachines} value={m.availDays ?? ""} placeholder="default" onChange={e => edit(m.machineNo, { availDays: e.target.value === "" ? null : Number(e.target.value) })} style={{ width: 100 }} /></td>
          <td><input className="pl-input" type="number" disabled={!canManageMachines} value={m.efficiency === null ? "" : Math.round(m.efficiency * 1000) / 10} placeholder="default" onChange={e => edit(m.machineNo, { efficiency: e.target.value === "" ? null : Number(e.target.value) / 100 })} style={{ width: 100 }} /></td>
          <td><input type="checkbox" disabled={!canManageMachines} checked={m.active} onChange={e => edit(m.machineNo, { active: e.target.checked })} /></td></tr>)}</tbody></table></div>
    </div>

    <div className="pl-card" style={{ marginBottom: 16 }}>
      <h3>Shared plans</h3>
      <p className="pl-sub-t">Every signed-in account (admin, boss, user) can SEE every monthly plan, on any device. Admin and boss can always edit. Choose whether accounts with the role <b>user</b> may also edit plans created by someone else.</p>
      <label style={{ fontSize: 13 }}><input type="checkbox" disabled={!canManageUsers} checked={usersEditAll} onChange={e => void setUsersEditAll(e.target.checked)} /> Users may edit all plans (off = users edit only the plans they created)</label>
    </div>

    <div className="pl-card" style={{ marginBottom: 16 }}>
      <h3>Users and roles</h3><p className="pl-sub-t">Roles come from the profiles table. Admin: everything. Boss: view, edit allocation, reports. User: upload, process and change machines on their own plans. New users must first sign up (Supabase Auth); then set the role here.</p>
      {!isSupabaseConfigured ? <div className="pl-notice info">User management needs Supabase (not configured in this preview).</div> :
        <div className="pl-tablewrap"><table className="pl-table"><thead><tr><th>Email</th><th>Name</th><th>Role</th></tr></thead>
          <tbody>{profiles.map(p => <tr key={p.id}><td>{p.email}</td><td>{p.full_name}</td><td><select className="pl-select" value={p.role} onChange={e => void setRole(p, e.target.value as ProfileRow["role"])}><option value="admin">admin</option><option value="boss">boss</option><option value="user">user</option></select></td></tr>)}
            {profiles.length === 0 && <tr><td colSpan={3} style={{ padding: 20, textAlign: "center", color: "#78857f" }}>No profiles loaded.</td></tr>}</tbody></table></div>}
    </div>
    {legacy}
  </>;
}
