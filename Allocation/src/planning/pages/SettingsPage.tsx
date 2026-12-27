import { Fragment, useCallback, useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { KeyRound, Plus, RefreshCw, Save, Shield, Trash2, UserPlus, X } from "lucide-react";
import { usePlan } from "../PlanContext";
import { Title } from "../ui";
import type { MachineDef } from "../../lib/planning/types";
import type { ProfileRow } from "../../lib/planning/db";
import {
  adminCreateUser,
  adminDeleteUser,
  adminUpdateUserPassword,
  adminUpdateUserPermissions,
  listProfiles
} from "../../lib/planning/db";
import { barOf, gaugeOf } from "../../lib/planning/derive";
import { isSupabaseConfigured } from "../../lib/supabase";
import type { AccessLevel, ModuleKey } from "../../lib/permissions";
import {
  MODULE_DEFS,
  defaultPermissionsForRole,
  resolvePermissions,
  summarizePermissions
} from "../../lib/permissions";

function PermissionMatrix({
  value,
  onChange,
  disabled,
  compact
}: {
  value: Record<ModuleKey, AccessLevel>;
  onChange: (next: Record<ModuleKey, AccessLevel>) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const toggleView = (key: ModuleKey, checked: boolean) => {
    onChange({
      ...value,
      [key]: checked ? (value[key] === "full" ? "full" : "view") : "none"
    });
  };
  const toggleFull = (key: ModuleKey, checked: boolean) => {
    onChange({
      ...value,
      [key]: checked ? "full" : (value[key] === "full" ? "view" : value[key])
    });
  };

  const groups: Array<"Planning" | "Daily Reports & Stock"> = ["Planning", "Daily Reports & Stock"];

  return (
    <div style={{ display: "grid", gridTemplateColumns: compact ? "repeat(auto-fit, minmax(280px, 1fr))" : "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
      {groups.map(group => (
        <div
          key={group}
          style={{
            border: "1px solid rgba(148, 163, 184, 0.22)",
            borderRadius: 8,
            overflow: "hidden",
            background: "rgba(15, 23, 42, 0.35)"
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "7px 10px",
              fontSize: 11.5,
              fontWeight: 700,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
              background: "rgba(148, 163, 184, 0.1)",
              color: "#cbd5e1"
            }}
          >
            <span>{group}</span>
            <span style={{ display: "flex", gap: 18, paddingRight: 4 }}>
              <span>View</span>
              <span>Full</span>
            </span>
          </div>
          <div>
            {MODULE_DEFS.filter(m => m.group === group).map(m => {
              const lvl = value[m.key] ?? "none";
              const hasView = lvl === "view" || lvl === "full";
              const hasFull = lvl === "full";
              return (
                <div
                  key={m.key}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 10px",
                    borderTop: "1px solid rgba(148, 163, 184, 0.12)",
                    fontSize: 12.5
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: hasView ? 600 : 400, color: hasView ? "#f8fafc" : "#94a3b8" }}>{m.label}</div>
                    {m.hint && <div style={{ fontSize: 10.5, color: "#64748b", marginTop: 1 }}>{m.hint}</div>}
                  </div>
                  <div style={{ display: "flex", gap: 28, alignItems: "center", flexShrink: 0, paddingRight: 10 }}>
                    <input
                      type="checkbox"
                      aria-label={`${m.label} view`}
                      disabled={disabled}
                      checked={hasView}
                      onChange={e => toggleView(m.key, e.target.checked)}
                      style={{ width: 15, height: 15, cursor: disabled ? "default" : "pointer" }}
                    />
                    <input
                      type="checkbox"
                      aria-label={`${m.label} full access`}
                      disabled={disabled}
                      checked={hasFull}
                      onChange={e => toggleFull(m.key, e.target.checked)}
                      style={{ width: 15, height: 15, cursor: disabled ? "default" : "pointer" }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function PlanSettings({ legacy }: { legacy: ReactNode }) {
  const { machines, saveMachines, canManageMachines, canManageUsers, setNotice, userId, usersEditAll, setUsersEditAll } = usePlan();
  const [list, setList] = useState<MachineDef[]>(machines);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [saving, setSaving] = useState(false);

  // Add user state
  const [showAddUser, setShowAddUser] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<ProfileRow["role"]>("user");
  const [newPerms, setNewPerms] = useState<Record<ModuleKey, AccessLevel>>(() => defaultPermissionsForRole("user"));
  const [userBusy, setUserBusy] = useState(false);
  const [loadingUsers, setLoadingUsers] = useState(false);

  // Edit existing user permissions drawer
  const [editingPermUserId, setEditingPermUserId] = useState<string | null>(null);
  const [draftRole, setDraftRole] = useState<ProfileRow["role"]>("user");
  const [draftPerms, setDraftPerms] = useState<Record<ModuleKey, AccessLevel>>(() => defaultPermissionsForRole("user"));

  // Password reset state
  const [resetTarget, setResetTarget] = useState<ProfileRow | null>(null);
  const [resetPassword, setResetPassword] = useState("");

  useEffect(() => { setList(machines); }, [machines]);

  const reloadProfiles = useCallback(async () => {
    if (!canManageUsers || !isSupabaseConfigured) return;
    setLoadingUsers(true);
    try {
      const rows = await listProfiles();
      setProfiles(rows);
    } catch (e) {
      setNotice({ kind: "error", text: String(e instanceof Error ? e.message : e) });
    } finally {
      setLoadingUsers(false);
    }
  }, [canManageUsers, setNotice]);

  useEffect(() => { void reloadProfiles(); }, [reloadProfiles]);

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

  const handleNewRoleChange = (role: ProfileRow["role"]) => {
    setNewRole(role);
    setNewPerms(defaultPermissionsForRole(role));
  };

  const openPermEditor = (p: ProfileRow) => {
    if (editingPermUserId === p.id) {
      setEditingPermUserId(null);
      return;
    }
    setEditingPermUserId(p.id);
    setDraftRole(p.role);
    setDraftPerms(resolvePermissions(p.role, p.permissions));
  };

  const savePermEditor = async (p: ProfileRow) => {
    if (p.id === userId && draftRole !== "admin" && !window.confirm("You are about to remove your own admin access. Continue?")) return;
    setUserBusy(true);
    try {
      await adminUpdateUserPermissions(p.id, draftRole, draftPerms);
      setProfiles(ps => ps.map(x => (x.id === p.id ? { ...x, role: draftRole, permissions: draftPerms } : x)));
      setEditingPermUserId(null);
      setNotice({ kind: "success", text: `Updated role & permissions for ${p.email ?? p.id}.` });
    } catch (e) {
      setNotice({ kind: "error", text: String(e instanceof Error ? e.message : e) });
    } finally {
      setUserBusy(false);
    }
  };

  const quickRoleChange = async (p: ProfileRow, role: ProfileRow["role"]) => {
    if (p.id === userId && role !== "admin" && !window.confirm("You are about to remove your own admin access. Continue?")) return;
    const defaults = defaultPermissionsForRole(role);
    setUserBusy(true);
    try {
      await adminUpdateUserPermissions(p.id, role, defaults);
      setProfiles(ps => ps.map(x => (x.id === p.id ? { ...x, role, permissions: defaults } : x)));
      if (editingPermUserId === p.id) {
        setDraftRole(role);
        setDraftPerms(defaults);
      }
      setNotice({ kind: "success", text: `Role set to "${role}" with default permissions for ${p.email ?? p.id}.` });
    } catch (e) {
      setNotice({ kind: "error", text: String(e instanceof Error ? e.message : e) });
    } finally {
      setUserBusy(false);
    }
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    const email = newEmail.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      setNotice({ kind: "error", text: "Please enter a valid email address." });
      return;
    }
    if (newPassword.length < 6) {
      setNotice({ kind: "error", text: "Password must be at least 6 characters." });
      return;
    }
    setUserBusy(true);
    try {
      const created = await adminCreateUser(email, newPassword, newName, newRole, newPerms);
      setProfiles(ps => [...ps.filter(x => x.id !== created.id), { ...created, permissions: newPerms }].sort((a, b) => (a.email ?? "").localeCompare(b.email ?? "")));
      setNewEmail("");
      setNewName("");
      setNewPassword("");
      setNewRole("user");
      setNewPerms(defaultPermissionsForRole("user"));
      setShowAddUser(false);
      setNotice({ kind: "success", text: `User ${created.email} created with role "${created.role}" and custom page permissions.` });
    } catch (err) {
      setNotice({ kind: "error", text: String(err instanceof Error ? err.message : err) });
    } finally {
      setUserBusy(false);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    if (resetPassword.length < 6) {
      setNotice({ kind: "error", text: "New password must be at least 6 characters." });
      return;
    }
    setUserBusy(true);
    try {
      await adminUpdateUserPassword(resetTarget.id, resetPassword);
      setNotice({ kind: "success", text: `Password updated for ${resetTarget.email ?? resetTarget.full_name}.` });
      setResetTarget(null);
      setResetPassword("");
    } catch (err) {
      setNotice({ kind: "error", text: String(err instanceof Error ? err.message : err) });
    } finally {
      setUserBusy(false);
    }
  };

  const handleDeleteUser = async (p: ProfileRow) => {
    if (p.id === userId) {
      setNotice({ kind: "error", text: "You cannot delete your own administrator account." });
      return;
    }
    if (!window.confirm(`Permanently delete user ${p.email ?? p.full_name}?\n\nThey will no longer be able to sign in.`)) return;
    setUserBusy(true);
    try {
      await adminDeleteUser(p.id);
      setProfiles(ps => ps.filter(x => x.id !== p.id));
      if (editingPermUserId === p.id) setEditingPermUserId(null);
      setNotice({ kind: "success", text: `User ${p.email ?? p.full_name} deleted.` });
    } catch (err) {
      setNotice({ kind: "error", text: String(err instanceof Error ? err.message : err) });
    } finally {
      setUserBusy(false);
    }
  };

  const applyAllPreset = (setter: (next: Record<ModuleKey, AccessLevel>) => void, level: AccessLevel) => {
    const next = {} as Record<ModuleKey, AccessLevel>;
    for (const m of MODULE_DEFS) next[m.key] = level;
    setter(next);
  };

  return <>
    <Title title="Settings" subtitle="Machine master, user roles, page permissions and application configuration." />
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
      <p className="pl-sub-t">Every account with Planning access can view every monthly plan on any device. Use the checkboxes in <b>Users and roles</b> below to control which pages each user can view or edit.</p>
      <label style={{ fontSize: 13 }}><input type="checkbox" disabled={!canManageUsers} checked={usersEditAll} onChange={e => void setUsersEditAll(e.target.checked)} /> Users with planning access may edit all plans</label>
    </div>

    <div className="pl-card" style={{ marginBottom: 16 }}>
      <div className="pl-toolbar" style={{ marginBottom: 6 }}>
        <h3 style={{ margin: 0 }}>Users and roles</h3>
        <span className="pl-pill grey">{profiles.length} account{profiles.length === 1 ? "" : "s"}</span>
        <span className="grow" />
        {canManageUsers && isSupabaseConfigured && (
          <>
            <button type="button" className="pl-btn small" disabled={loadingUsers || userBusy} onClick={() => void reloadProfiles()}>
              <RefreshCw size={14} /> Refresh
            </button>
            <button type="button" className="pl-btn small primary" disabled={userBusy} onClick={() => setShowAddUser(v => !v)}>
              {showAddUser ? <><X size={14} /> Cancel</> : <><UserPlus size={14} /> Add user</>}
            </button>
          </>
        )}
      </div>
      <p className="pl-sub-t">
        Select a role preset (<b>admin</b>, <b>boss</b>, or <b>user</b>) and customize exactly which pages each person gets <b>View</b> or <b>Full Access</b> to using the checkboxes. On <b>APM–SAP Reconciliation</b>, View = search &amp; print labels only; Full = upload, clear, export &amp; snapshots.
      </p>

      {!isSupabaseConfigured ? (
        <div className="pl-notice info">User management needs Supabase (not configured in this preview).</div>
      ) : (
        <>
          {canManageUsers && showAddUser && (
            <form
              onSubmit={e => void handleCreateUser(e)}
              style={{
                border: "1px solid rgba(16, 185, 129, 0.35)",
                background: "rgba(16, 185, 129, 0.06)",
                borderRadius: 10,
                padding: 14,
                marginBottom: 14
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>Create new user account</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10, alignItems: "end", marginBottom: 12 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span>Email address *</span>
                  <input className="pl-input" type="email" required placeholder="worker@warpknit.com" value={newEmail} onChange={e => setNewEmail(e.target.value)} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span>Full name</span>
                  <input className="pl-input" type="text" placeholder="e.g. Rahim" value={newName} onChange={e => setNewName(e.target.value)} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span>Password (min 6 chars) *</span>
                  <input className="pl-input" type="password" required minLength={6} placeholder="Set login password" value={newPassword} onChange={e => setNewPassword(e.target.value)} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span>Role preset</span>
                  <select className="pl-select" value={newRole} onChange={e => handleNewRoleChange(e.target.value as ProfileRow["role"])}>
                    <option value="user">user (Label print only)</option>
                    <option value="boss">boss</option>
                    <option value="admin">admin</option>
                  </select>
                </label>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>Page permissions (check View and/or Full access)</span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button type="button" className="pl-btn small" onClick={() => setNewPerms(defaultPermissionsForRole("user"))}>Preset: Label Only</button>
                  <button type="button" className="pl-btn small" onClick={() => setNewPerms(defaultPermissionsForRole("boss"))}>Preset: Boss</button>
                  <button type="button" className="pl-btn small" onClick={() => applyAllPreset(setNewPerms, "view")}>All View</button>
                  <button type="button" className="pl-btn small" onClick={() => applyAllPreset(setNewPerms, "full")}>All Full</button>
                  <button type="button" className="pl-btn small" onClick={() => applyAllPreset(setNewPerms, "none")}>Clear All</button>
                </div>
              </div>
              <PermissionMatrix value={newPerms} onChange={setNewPerms} disabled={userBusy} compact />

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
                <button type="button" className="pl-btn small" onClick={() => setShowAddUser(false)}>Cancel</button>
                <button type="submit" className="pl-btn primary small" disabled={userBusy}>
                  <UserPlus size={14} /> {userBusy ? "Creating..." : "Create user"}
                </button>
              </div>
            </form>
          )}

          {canManageUsers && resetTarget && (
            <form
              onSubmit={e => void handleResetPassword(e)}
              style={{
                border: "1px solid rgba(245, 158, 11, 0.4)",
                background: "rgba(245, 158, 11, 0.08)",
                borderRadius: 10,
                padding: 12,
                marginBottom: 14,
                display: "flex",
                flexWrap: "wrap",
                gap: 10,
                alignItems: "center"
              }}
            >
              <span style={{ fontSize: 13 }}>Reset password for <b>{resetTarget.email ?? resetTarget.full_name}</b>:</span>
              <input className="pl-input" type="password" required minLength={6} placeholder="New password (min 6 chars)" value={resetPassword} onChange={e => setResetPassword(e.target.value)} style={{ minWidth: 200 }} />
              <button type="submit" className="pl-btn primary small" disabled={userBusy}><KeyRound size={14} /> Save password</button>
              <button type="button" className="pl-btn small" onClick={() => { setResetTarget(null); setResetPassword(""); }}>Cancel</button>
            </form>
          )}

          <div className="pl-tablewrap">
            <table className="pl-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Access Summary</th>
                  {canManageUsers && <th style={{ textAlign: "right" }}>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {profiles.map(p => {
                  const isEditing = editingPermUserId === p.id;
                  return (
                    <Fragment key={p.id}>
                      <tr>
                        <td><b>{p.email}</b>{p.id === userId && <span className="pl-pill blue" style={{ marginLeft: 8 }}>You</span>}</td>
                        <td>{p.full_name}</td>
                        <td>
                          <select
                            className="pl-select"
                            disabled={!canManageUsers || userBusy}
                            value={p.role}
                            onChange={e => void quickRoleChange(p, e.target.value as ProfileRow["role"])}
                          >
                            <option value="admin">admin</option>
                            <option value="boss">boss</option>
                            <option value="user">user</option>
                          </select>
                        </td>
                        <td>
                          <span className={`pl-pill ${p.role === "admin" ? "green" : p.role === "boss" ? "blue" : "grey"}`}>
                            {summarizePermissions(p.role, p.permissions)}
                          </span>
                        </td>
                        {canManageUsers && (
                          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                            <button
                              type="button"
                              className={`pl-btn small ${isEditing ? "primary" : ""}`}
                              disabled={userBusy}
                              onClick={() => openPermEditor(p)}
                              style={{ marginRight: 6 }}
                            >
                              <Shield size={13} /> {isEditing ? "Close" : "Permissions"}
                            </button>
                            <button
                              type="button"
                              className="pl-btn small"
                              disabled={userBusy}
                              title="Reset password"
                              onClick={() => { setResetTarget(p); setResetPassword(""); }}
                              style={{ marginRight: 6 }}
                            >
                              <KeyRound size={13} /> Reset PW
                            </button>
                            <button
                              type="button"
                              className="pl-btn danger small"
                              disabled={userBusy || p.id === userId}
                              title={p.id === userId ? "Cannot delete your own account" : "Delete user"}
                              onClick={() => void handleDeleteUser(p)}
                            >
                              <Trash2 size={13} /> Delete
                            </button>
                          </td>
                        )}
                      </tr>
                      {canManageUsers && isEditing && (
                        <tr>
                          <td colSpan={5} style={{ padding: 14, background: "rgba(15, 23, 42, 0.55)" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                                <span style={{ fontSize: 13, fontWeight: 700 }}>Permissions for {p.email}</span>
                                <select
                                  className="pl-select"
                                  value={draftRole}
                                  onChange={e => {
                                    const r = e.target.value as ProfileRow["role"];
                                    setDraftRole(r);
                                    setDraftPerms(defaultPermissionsForRole(r));
                                  }}
                                >
                                  <option value="user">user (preset)</option>
                                  <option value="boss">boss (preset)</option>
                                  <option value="admin">admin (preset)</option>
                                </select>
                              </div>
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                <button type="button" className="pl-btn small" onClick={() => setDraftPerms(defaultPermissionsForRole("user"))}>Label Only</button>
                                <button type="button" className="pl-btn small" onClick={() => applyAllPreset(setDraftPerms, "view")}>All View</button>
                                <button type="button" className="pl-btn small" onClick={() => applyAllPreset(setDraftPerms, "full")}>All Full</button>
                                <button type="button" className="pl-btn small" onClick={() => applyAllPreset(setDraftPerms, "none")}>Clear All</button>
                              </div>
                            </div>
                            <PermissionMatrix value={draftPerms} onChange={setDraftPerms} disabled={userBusy} />
                            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
                              <button type="button" className="pl-btn small" onClick={() => setEditingPermUserId(null)}>Cancel</button>
                              <button type="button" className="pl-btn primary small" disabled={userBusy} onClick={() => void savePermEditor(p)}>
                                <Save size={14} /> Save permissions
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {profiles.length === 0 && (
                  <tr>
                    <td colSpan={canManageUsers ? 5 : 4} style={{ padding: 20, textAlign: "center", color: "#78857f" }}>
                      No profiles loaded.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
    {legacy}
  </>;
}
