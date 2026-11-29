import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Role } from "../types";
import type { MachineDef, OrderResult } from "../lib/planning/types";
import type { Computed, PlanDoc } from "../lib/planning/plan";
import {
  applyMachineChange, applyReorder, checkMachineChange, computePlan, newId, resetToAutomatic, setPriority as setPriorityOp, setSchedule as setScheduleOp
} from "../lib/planning/plan";
import type { NewUpload, PlanSummaryRow } from "../lib/planning/db";
import { addDowntime, friendlyDbError, listPlans, loadDowntime, loadMachineMaster, loadPlan, removeDowntime, saveMachineMaster, savePlan } from "../lib/planning/db";
import { DEFAULT_MACHINES } from "../lib/planning/plan";

export type NoticeKind = "error" | "warning" | "success" | "info";
export interface Notice { kind: NoticeKind; text: string }

export interface PlanContextValue {
  role: Role;
  userId: string;
  who: string;
  canUpload: boolean;
  canConfirm: boolean;
  canChangeMachines: boolean;
  canManageMachines: boolean;
  canManageUsers: boolean;
  machines: MachineDef[];
  plans: PlanSummaryRow[];
  doc: PlanDoc | null;
  comp: Computed | null;
  loading: boolean;
  busy: boolean;
  dirty: boolean;
  canUndo: boolean;
  pendingUploads: NewUpload[];
  notice: Notice | null;
  setNotice: (n: Notice | null) => void;
  refreshPlans: () => Promise<void>;
  openPlan: (id: string) => Promise<void>;
  adoptDoc: (doc: PlanDoc, uploads: NewUpload[]) => void;
  changeMachine: (poNumber: string, machineNo: number | null, freezeOthers: boolean) => boolean;
  undo: () => void;
  resetAuto: () => void;
  reorder: (poNumber: string, direction: -1 | 1) => void;
  setSchedule: (poNumber: string, start: string | null, end: string | null) => void;
  setPriority: (poNumber: string, priority: number | null) => void;
  updateDoc: (fn: (d: PlanDoc) => PlanDoc) => void;
  recalc: () => void;
  save: (label?: string) => Promise<boolean>;
  confirm: () => Promise<boolean>;
  confirmUpload: (doc: PlanDoc, uploads: NewUpload[]) => Promise<boolean>;
  queueUploads: (uploads: NewUpload[]) => void;
  reloadMachines: () => Promise<void>;
  saveMachines: (list: MachineDef[]) => Promise<boolean>;
  addMachineDowntime: (machineNo: number, start: string, end: string, reason: string) => Promise<void>;
  deleteDowntime: (id: string) => Promise<void>;
  editBlockedReason: string;
}

const Ctx = createContext<PlanContextValue | null>(null);

export function usePlan(): PlanContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePlan must be used inside <PlanProvider>");
  return v;
}

const LAST_KEY = "wk-last-plan-id";

export function PlanProvider({ role, userId, userEmail, enabled, children }: { role: Role; userId: string; userEmail: string | null; enabled: boolean; children: ReactNode }) {
  const who = userEmail ?? "local user";
  const [machines, setMachines] = useState<MachineDef[]>(DEFAULT_MACHINES);
  const [plans, setPlans] = useState<PlanSummaryRow[]>([]);
  const [doc, setDoc] = useState<PlanDoc | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [stack, setStack] = useState<PlanDoc[]>([]);
  const [pendingUploads, setPendingUploads] = useState<NewUpload[]>([]);
  const [notice, setNoticeState] = useState<Notice | null>(null);
  const timer = useRef<number | null>(null);

  const setNotice = useCallback((n: Notice | null) => {
    setNoticeState(n);
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (n && n.kind !== "error") timer.current = window.setTimeout(() => setNoticeState(null), 6000);
  }, []);

  const comp = useMemo<Computed | null>(() => (doc ? computePlan(doc) : null), [doc]);

  const canUpload = role === "admin" || role === "user";
  const canConfirm = role === "admin" || role === "user";
  const canManageMachines = role === "admin";
  const canManageUsers = role === "admin";
  // A "user" may only change plans they created (the database enforces the same rule with RLS).
  const ownsPlan = !doc || doc.id === "" || role !== "user" || doc.createdBy === userId || doc.createdBy === "" || doc.createdBy === who;
  const canChangeMachines = role !== "user" || ownsPlan;
  const editBlockedReason = canChangeMachines ? "" : "This plan was created by another user, so your account can view it but not change it.";

  const reloadMachines = useCallback(async () => {
    try { setMachines(await loadMachineMaster()); } catch (e) { setNotice({ kind: "error", text: friendlyDbError(e instanceof Error ? e.message : String(e)) }); }
  }, [setNotice]);

  const refreshPlans = useCallback(async () => {
    try { setPlans(await listPlans()); } catch (e) { setNotice({ kind: "error", text: friendlyDbError(e instanceof Error ? e.message : String(e)) }); }
  }, [setNotice]);

  const openPlan = useCallback(async (id: string) => {
    setBusy(true);
    try {
      const d = await loadPlan(id, machines);
      setDoc(d); setStack([]); setDirty(false); setPendingUploads([]);
      try { localStorage.setItem(LAST_KEY, id); } catch { /* ignore */ }
    } catch (e) {
      setNotice({ kind: "error", text: `Could not open the plan: ${friendlyDbError(e instanceof Error ? e.message : String(e))}` });
    } finally { setBusy(false); }
  }, [machines, setNotice]);

  // initial load after sign-in: machines, plan list, then the last opened (or newest) plan
  useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const m = await loadMachineMaster();
        if (!alive) return;
        setMachines(m);
        const list = await listPlans();
        if (!alive) return;
        setPlans(list);
        let pick: string | null = null;
        try { pick = localStorage.getItem(LAST_KEY); } catch { pick = null; }
        if (!pick || !list.find(p => p.id === pick)) pick = list.length ? list[0].id : null;
        if (pick) { const d = await loadPlan(pick, m); if (alive) setDoc(d); }
      } catch (e) {
        if (alive) setNotice({ kind: "error", text: `Could not load planning data: ${friendlyDbError(e instanceof Error ? e.message : String(e))}` });
      } finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, [enabled, setNotice]);

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const adoptDoc = useCallback((d: PlanDoc, uploads: NewUpload[]) => {
    setDoc(d); setStack([]); setDirty(true); setPendingUploads(uploads);
  }, []);

  const push = useCallback((next: PlanDoc) => {
    setStack(s => (doc ? [...s.slice(-49), doc] : s));
    setDoc(next);
    setDirty(true);
  }, [doc]);

  const changeMachine = useCallback((poNumber: string, machineNo: number | null, freezeOthers: boolean): boolean => {
    if (!doc || !comp) return false;
    if (!canChangeMachines) { setNotice({ kind: "error", text: editBlockedReason }); return false; }
    const order: OrderResult | undefined = comp.final.orders.find(r => r.poNumber === poNumber);
    if (!order) return false;
    if (machineNo !== null) {
      const chk = checkMachineChange(doc, order, machineNo);
      if (!chk.ok) { setNotice({ kind: "error", text: chk.message }); return false; }
      if (chk.warning) setNotice({ kind: "warning", text: chk.warning });
    }
    push(applyMachineChange(doc, comp.final, poNumber, machineNo, freezeOthers, who));
    if (machineNo !== null) setNotice({ kind: "success", text: `PO ${poNumber} moved to machine ${machineNo}. Loads, utilization and schedule were recalculated. Remember to Save changes.` });
    return true;
  }, [doc, comp, push, who, canChangeMachines, editBlockedReason, setNotice]);

  const undo = useCallback(() => {
    if (!doc || stack.length === 0) return;
    const prev = stack[stack.length - 1];
    setStack(stack.slice(0, -1));
    setDoc({ ...prev, pendingHistory: [...doc.pendingHistory, { id: newId(), at: new Date().toISOString(), by: who, poNumber: "*", action: "undo", fromMachine: null, toMachine: null, detail: "Last change undone" }] });
    setDirty(true);
    setNotice({ kind: "info", text: "Last change undone." });
  }, [doc, stack, who, setNotice]);

  const resetAuto = useCallback(() => {
    if (!doc) return;
    if (!canChangeMachines) { setNotice({ kind: "error", text: editBlockedReason }); return; }
    push(resetToAutomatic(doc, who));
    setNotice({ kind: "info", text: "All manual changes were removed. The automatic allocation is shown again." });
  }, [doc, push, who, canChangeMachines, editBlockedReason, setNotice]);

  const reorder = useCallback((poNumber: string, direction: -1 | 1) => {
    if (!doc || !comp) return;
    if (!canChangeMachines) { setNotice({ kind: "error", text: editBlockedReason }); return; }
    const r = applyReorder(doc, comp.final, poNumber, direction, who);
    if (r.message) { setNotice({ kind: "warning", text: r.message }); return; }
    push(r.doc);
  }, [doc, comp, push, who, canChangeMachines, editBlockedReason, setNotice]);

  const setSchedule = useCallback((poNumber: string, start: string | null, end: string | null) => {
    if (!doc) return;
    if (!canChangeMachines) { setNotice({ kind: "error", text: editBlockedReason }); return; }
    if (start && end && start > end) { setNotice({ kind: "error", text: "The end date cannot be before the start date." }); return; }
    push(setScheduleOp(doc, poNumber, start, end, who));
  }, [doc, push, who, canChangeMachines, editBlockedReason, setNotice]);

  const setPriority = useCallback((poNumber: string, priority: number | null) => {
    if (!doc) return;
    if (!canChangeMachines) { setNotice({ kind: "error", text: editBlockedReason }); return; }
    push(setPriorityOp(doc, poNumber, priority, who));
  }, [doc, push, who, canChangeMachines, editBlockedReason, setNotice]);

  const updateDoc = useCallback((fn: (d: PlanDoc) => PlanDoc) => {
    if (!doc) return;
    push(fn(doc));
  }, [doc, push]);

  const recalc = useCallback(() => {
    if (!doc) return;
    setDoc({ ...doc });
    setNotice({ kind: "success", text: "Allocation recalculated from the current uploads and settings." });
  }, [doc, setNotice]);

  const persist = useCallback(async (status: "draft" | "confirmed" | null, label: string): Promise<boolean> => {
    if (!doc || !comp) return false;
    setBusy(true);
    try {
      const saved = await savePlan(doc, comp, { who, status: status ?? doc.status, uploads: pendingUploads, snapshotLabel: label });
      setDoc(saved); setDirty(false); setPendingUploads([]); setStack([]);
      try { localStorage.setItem(LAST_KEY, saved.id); } catch { /* ignore */ }
      await refreshPlans();
      setNotice({ kind: "success", text: status === "confirmed" ? "Plan confirmed and saved." : "Changes saved." });
      return true;
    } catch (e) {
      setNotice({ kind: "error", text: `Save failed - nothing was partially stored: ${friendlyDbError(e instanceof Error ? e.message : String(e))}` });
      return false;
    } finally { setBusy(false); }
  }, [doc, comp, who, pendingUploads, refreshPlans, setNotice]);

  const save = useCallback((label?: string) => persist(null, label ?? "Saved changes"), [persist]);
  const confirm = useCallback(() => persist("confirmed", "Plan confirmed"), [persist]);

  /** Upload page: build the plan from the uploaded files, run the allocation and save it in one step. */
  const confirmUpload = useCallback(async (d: PlanDoc, uploads: NewUpload[]): Promise<boolean> => {
    setBusy(true);
    try {
      const c = computePlan(d);
      const saved = await savePlan(d, c, { who, status: "confirmed", uploads, snapshotLabel: "Upload confirmed" });
      setDoc(saved); setDirty(false); setPendingUploads([]); setStack([]);
      try { localStorage.setItem(LAST_KEY, saved.id); } catch { /* ignore */ }
      await refreshPlans();
      setNotice({ kind: "success", text: "Upload confirmed: allocation calculated and saved." });
      return true;
    } catch (e) {
      setNotice({ kind: "error", text: `Could not save the plan - nothing was partially stored: ${friendlyDbError(e instanceof Error ? e.message : String(e))}` });
      return false;
    } finally { setBusy(false); }
  }, [who, refreshPlans, setNotice]);

  const queueUploads = useCallback((u: NewUpload[]) => { setPendingUploads(p => [...p, ...u]); }, []);

  const saveMachines = useCallback(async (list: MachineDef[]): Promise<boolean> => {
    try {
      await saveMachineMaster(list);
      setMachines(list);
      setNotice({ kind: "success", text: "Machine master saved. New plans use it; open plans keep the machine list they were created with until you recalculate." });
      return true;
    } catch (e) { setNotice({ kind: "error", text: friendlyDbError(e instanceof Error ? e.message : String(e)) }); return false; }
  }, [setNotice]);

  const addMachineDowntime = useCallback(async (machineNo: number, start: string, end: string, reason: string) => {
    try {
      await addDowntime({ machineNo, start, end, reason });
      const dt = await loadDowntime();
      setDoc(d => (d ? { ...d, downtime: dt } : d));
    } catch (e) { setNotice({ kind: "error", text: friendlyDbError(e instanceof Error ? e.message : String(e)) }); }
  }, [setNotice]);

  const deleteDowntime = useCallback(async (id: string) => {
    try {
      await removeDowntime(id);
      const dt = await loadDowntime();
      setDoc(d => (d ? { ...d, downtime: dt } : d));
    } catch (e) { setNotice({ kind: "error", text: friendlyDbError(e instanceof Error ? e.message : String(e)) }); }
  }, [setNotice]);

  const value: PlanContextValue = {
    role, userId, who, canUpload, canConfirm, canChangeMachines, canManageMachines, canManageUsers, machines, plans, doc, comp, loading, busy, dirty,
    canUndo: stack.length > 0, pendingUploads, notice, setNotice, refreshPlans, openPlan, adoptDoc, changeMachine, undo, resetAuto, reorder, setSchedule, setPriority,
    updateDoc, recalc, save, confirm, confirmUpload, queueUploads, reloadMachines, saveMachines, addMachineDowntime, deleteDowntime, editBlockedReason
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
