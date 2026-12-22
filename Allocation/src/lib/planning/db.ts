import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Role } from "../types";
import type { MachineDef, OrderResult } from "../lib/planning/types";
import type { Computed, OrderPatch, PlanDoc } from "../lib/planning/plan";
import {
  setMachineHours as setMachineHoursOp, addConfirmation as addConfirmationOp, addOrder as addOrderOp, applyMachineChange, applyReorder, checkMachineChange, cloneAsNewVersion, computePlan, deleteOrder as deleteOrderOp,
  carryServerFields, newId, removeConfirmation as removeConfirmationOp, resetToAutomatic, setPriority as setPriorityOp, setSchedule as setScheduleOp, updateOrder as updateOrderOp
} from "../lib/planning/plan";
import type { NewUpload, PlanSummaryRow } from "../lib/planning/db";
import { addDowntime, friendlyDbError, listPlans, loadDowntime, loadMachineMaster, loadPlan, removeDowntime, saveMachineMaster, savePlan, savePoKoMap, loadPoKoMap, loadAppSettings, saveUsersEditAll, getPlanRowVersion } from "../lib/planning/db";
import type { AllocItem, KoItem, ProdItem, ProductionMode } from "../lib/planning/uploads";
import { applyMachineAllocation, applyPoKo, applyProductionUpload, attachBatch, makeBatch } from "../lib/planning/uploads";
import { DEFAULT_MACHINES } from "../lib/planning/plan";
import { clearPersistentState } from "./usePersistent";

export type NoticeKind = "error" | "warning" | "success" | "info";
export interface Notice { kind: NoticeKind; text: string }

export interface PlanContextValue {
  role: Role;
  userId: string;
  who: string;
  canUpload: boolean;
  canConfirm: boolean;
  canChangeMachines: boolean;
  canEditOrders: boolean;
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
  refreshPlans: (force?: boolean) => Promise<void>;
  openPlan: (id: string) => Promise<void>;
  reloadPlan: () => Promise<void>;
  adoptDoc: (doc: PlanDoc, uploads: NewUpload[]) => void;
  changeMachine: (poNumber: string, machineNo: number | null, freezeOthers: boolean) => boolean;
  undo: () => void;
  resetAuto: () => void;
  reorder: (poNumber: string, direction: -1 | 1) => void;
  setSchedule: (poNumber: string, start: string | null, end: string | null) => void;
  setPriority: (poNumber: string, priority: number | null) => void;
  /** Machine operating hours: 24, 16 or null (= plan default). Recalculates at once; asks before leaving the machine overloaded. */
  setMachineHours: (machineNo: number, hours: 16 | 24 | null) => boolean;
  applyAllocationUpload: (items: AllocItem[], meta: { fileName: string; fileHash: string }) => Promise<boolean>;
  applyProduction: (items: ProdItem[], meta: { mode: ProductionMode; date: string; fileName: string; fileHash: string; totalRows: number }) => Promise<boolean>;
  savePoKo: (items: KoItem[], saveUnmatched: boolean, meta: { fileName: string; fileHash: string }) => Promise<boolean>;
  addOrder: (o: { poNumber: string; ko?: string; materialCode: string; description: string; qty: number }) => boolean;
  updateOrder: (poNumber: string, patch: OrderPatch) => boolean;
  deleteOrder: (poNumber: string) => void;
  addConfirmation: (c: { poNumber: string; qty: number; prodDate: string | null; machineNo: number | null; note: string }) => boolean;
  removeConfirmation: (id: string) => void;
  updateDoc: (fn: (d: PlanDoc) => PlanDoc) => void;
  recalc: () => void;
  save: (label?: string) => Promise<boolean>;
  confirm: () => Promise<boolean>;
  saveAsNewVersion: () => Promise<boolean>;
  confirmUpload: (doc: PlanDoc, uploads: NewUpload[]) => Promise<boolean>;
  queueUploads: (uploads: NewUpload[]) => void;
  reloadMachines: () => Promise<void>;
  saveMachines: (list: MachineDef[]) => Promise<boolean>;
  addMachineDowntime: (machineNo: number, start: string, end: string, reason: string) => Promise<void>;
  deleteDowntime: (id: string) => Promise<void>;
  editBlockedReason: string;
  /** Changes are saved to the database automatically a moment after you make them. */
  autoSave: boolean;
  setAutoSave: (v: boolean) => void;
  /** Admin switch: accounts with the role "user" may edit every plan (not only the ones they created). */
  usersEditAll: boolean;
  setUsersEditAll: (v: boolean) => Promise<void>;
}

const Ctx = createContext<PlanContextValue | null>(null);

export function usePlan(): PlanContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePlan must be used inside <PlanProvider>");
  return v;
}

const LAST_KEY = "wk-last-plan-id";
const DRAFT_KEY = "wk-draft-v2";

interface Draft { doc: PlanDoc; uploads: NewUpload[]; userId: string }

function readDraft(userId: string): Draft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as Draft;
    return d && d.userId === userId && d.doc ? d : null;
  } catch { return null; }
}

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
  const [usersEditAll, setUsersEditAllState] = useState(true);
  const [autoSave, setAutoSaveState] = useState(() => { try { return localStorage.getItem("wk-autosave") !== "0"; } catch { return true; } });
  const docRef = useRef<PlanDoc | null>(null);
  const dirtyRef = useRef(false);
  const lastRemoteCheck = useRef(0);
  const failedDoc = useRef<PlanDoc | null>(null);
  const lock = useRef(false); // blocks double clicks / overlapping saves (state updates are too slow to do that)
  const initFor = useRef<string | null>(null);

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
  // A "user" may only change plans they created (the database enforces the same rule).
  docRef.current = doc;
  dirtyRef.current = dirty;
  const ownsPlan = !doc || doc.id === "" || role !== "user" || usersEditAll || doc.createdBy === userId || doc.createdBy === "" || doc.createdBy === who;
  const canChangeMachines = role !== "user" || ownsPlan;
  const canEditOrders = (role === "admin" || role === "user") && ownsPlan;
  const editBlockedReason = canChangeMachines ? "" : "This plan was created by another user and the administrator allows users to edit only their own plans, so your account can view it but not change it.";
  const errText = (e: unknown) => friendlyDbError(e instanceof Error ? e.message : String(e));

  const reloadMachines = useCallback(async () => {
    try { setMachines(await loadMachineMaster()); } catch (e) { setNotice({ kind: "error", text: errText(e) }); }
  }, [setNotice]);

  const lastPlansFetch = useRef(0);
  const refreshPlans = useCallback(async (force = true) => {
    if (!force && Date.now() - lastPlansFetch.current < 30000) return; // opening a page does not re-download a list that is only seconds old
    try { setPlans(await listPlans()); lastPlansFetch.current = Date.now(); } catch (e) { setNotice({ kind: "error", text: errText(e) }); }
  }, [setNotice]);

  const openPlan = useCallback(async (id: string) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const d = await loadPlan(id, machines);
      setDoc(d); setStack([]); setDirty(false); setPendingUploads([]);
      try { localStorage.setItem(LAST_KEY, id); sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
    } catch (e) {
      setNotice({ kind: "error", text: `Could not open the plan: ${errText(e)}` });
    } finally { lock.current = false; setBusy(false); }
  }, [machines, setNotice]);

  const reloadPlan = useCallback(async () => {
    if (!doc || doc.id === "") return;
    if (dirty && !window.confirm("Reloading discards your unsaved changes. Continue?")) return;
    await openPlan(doc.id);
  }, [doc, dirty, openPlan]);

  // Load once per signed-in user (NOT on every re-render or tab focus): machines, plan list, then the unsaved draft or the last opened plan.
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    if (initFor.current === userId) return;
    initFor.current = userId;
    void (async () => {
      setLoading(true);
      try {
        const m = await loadMachineMaster();
        if (!mounted.current) return;
        setMachines(m);
        loadAppSettings().then(s => { if (mounted.current) setUsersEditAllState(s.usersEditAllPlans); }).catch(() => { /* default: shared */ });
        const list = await listPlans();
        if (!mounted.current) return;
        setPlans(list); lastPlansFetch.current = Date.now();
        const draft = readDraft(userId);
        if (draft) {
          setDoc(draft.doc); setPendingUploads(draft.uploads ?? []); setDirty(true);
          setNoticeState({ kind: "info", text: "Your unsaved changes were restored. Press Save changes to store them." });
          return;
        }
        let pick: string | null = null;
        try { pick = localStorage.getItem(LAST_KEY); } catch { pick = null; }
        if (!pick || !list.find(p => p.id === pick)) pick = list.length ? list[0].id : null;
        if (pick) { const d = await loadPlan(pick, m); if (mounted.current) setDoc(d); }
      } catch (e) {
        initFor.current = null; // allow a retry
        if (mounted.current) setNotice({ kind: "error", text: `Could not load planning data: ${errText(e)}` });
      } finally { if (mounted.current) setLoading(false); }
    })();
  }, [enabled, userId, setNotice]);

  // keep unsaved work in this browser tab (survives navigation and a refresh)
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        if (dirty && doc) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ doc, uploads: pendingUploads, userId } as Draft));
        else sessionStorage.removeItem(DRAFT_KEY);
      } catch { /* storage full: the in-memory copy is still there */ }
    }, 600);
    return () => window.clearTimeout(id);
  }, [dirty, doc, pendingUploads, userId]);

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  // forget per-user UI state when the account changes / signs out
  useEffect(() => () => { clearPersistentState("wk-ui:"); }, []);

  const adoptDoc = useCallback((d: PlanDoc, uploads: NewUpload[]) => {
    setDoc(d); setStack([]); setDirty(true); setPendingUploads(uploads);
  }, []);

  const push = useCallback((next: PlanDoc) => {
    setStack(s => (doc ? [...s.slice(-49), doc] : s));
    setDoc(next);
    setDirty(true);
  }, [doc]);

  const guardEdit = useCallback((): boolean => {
    if (!canChangeMachines) { setNotice({ kind: "error", text: editBlockedReason }); return false; }
    return true;
  }, [canChangeMachines, editBlockedReason, setNotice]);

  const changeMachine = useCallback((poNumber: string, machineNo: number | null, freezeOthers: boolean): boolean => {
    if (!doc || !comp || !guardEdit()) return false;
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
  }, [doc, comp, push, who, guardEdit, setNotice]);

  const undo = useCallback(() => {
    if (!doc || stack.length === 0) return;
    const prev = stack[stack.length - 1];
    setStack(stack.slice(0, -1));
    setDoc({ ...carryServerFields(prev, doc), pendingHistory: [...doc.pendingHistory, { id: newId(), at: new Date().toISOString(), by: who, poNumber: "*", action: "undo", fromMachine: null, toMachine: null, detail: "Last change undone" }] });
    setDirty(true);
    setNotice({ kind: "info", text: "Last change undone." });
  }, [doc, stack, who, setNotice]);

  const resetAuto = useCallback(() => {
    if (!doc || !guardEdit()) return;
    push(resetToAutomatic(doc, who));
    setNotice({ kind: "info", text: "All manual changes were removed. The automatic allocation is shown again." });
  }, [doc, push, who, guardEdit, setNotice]);

  const reorder = useCallback((poNumber: string, direction: -1 | 1) => {
    if (!doc || !comp || !guardEdit()) return;
    const r = applyReorder(doc, comp.final, poNumber, direction, who);
    if (r.message) { setNotice({ kind: "warning", text: r.message }); return; }
    push(r.doc);
  }, [doc, comp, push, who, guardEdit, setNotice]);

  const setSchedule = useCallback((poNumber: string, start: string | null, end: string | null) => {
    if (!doc || !guardEdit()) return;
    if (start && end && start > end) { setNotice({ kind: "error", text: "The end date cannot be before the start date." }); return; }
    push(setScheduleOp(doc, poNumber, start, end, who));
  }, [doc, push, who, guardEdit, setNotice]);

  const setPriority = useCallback((poNumber: string, priority: number | null) => {
    if (!doc || !guardEdit()) return;
    push(setPriorityOp(doc, poNumber, priority, who));
  }, [doc, push, who, guardEdit, setNotice]);

  const guardOrders = useCallback((): boolean => {
    if (!canEditOrders) { setNotice({ kind: "error", text: role === "boss" ? "Boss accounts can change machines and schedules but not the order list." : editBlockedReason || "Your account cannot edit orders." }); return false; }
    return true;
  }, [canEditOrders, role, editBlockedReason, setNotice]);

  const addOrder = useCallback((o: { poNumber: string; ko?: string; materialCode: string; description: string; qty: number }): boolean => {
    if (!doc || !guardOrders()) return false;
    const r = addOrderOp(doc, o, who);
    if (r.error) { setNotice({ kind: "error", text: r.error }); return false; }
    push(r.doc);
    if (r.ko) {
      const batch = makeBatch({
        kind: "po_ko",
        fileName: `manual:${r.poNumber}`,
        fileHash: `manual-po-${r.poNumber}-${r.ko}-${Date.now()}`,
        rowsTotal: 1,
        rowsApplied: 1,
        rowsSkipped: 0,
        summary: { source: "manual order add", po: r.poNumber, ko: r.ko },
        who
      });
      void savePoKoMap([{ po_number: r.poNumber, ko_number: r.ko }], batch).catch(err => {
        console.warn("Could not sync new PO/KO mapping to database:", err);
      });
    }
    setNotice({ kind: "success", text: `PO ${r.poNumber} (KO ${r.ko}) added and allocated. Press Save changes to store it.` });
    return true;
  }, [doc, push, who, guardOrders, setNotice]);

  const updateOrder = useCallback((poNumber: string, patch: OrderPatch): boolean => {
    if (!doc || !guardOrders()) return false;
    const r = updateOrderOp(doc, poNumber, patch, who);
    if (r.error) { setNotice({ kind: "error", text: r.error }); return false; }
    if (r.doc !== doc) {
      push(r.doc);
      if (r.ko) {
        const batch = makeBatch({
          kind: "po_ko",
          fileName: `manual:${r.poNumber}`,
          fileHash: `manual-po-upd-${r.poNumber}-${r.ko}-${Date.now()}`,
          rowsTotal: 1,
          rowsApplied: 1,
          rowsSkipped: 0,
          summary: { source: "manual order edit", po: r.poNumber, ko: r.ko },
          who
        });
        void savePoKoMap([{ po_number: r.poNumber, ko_number: r.ko }], batch).catch(err => {
          console.warn("Could not sync updated PO/KO mapping to database:", err);
        });
      }
    }
    return true;
  }, [doc, push, who, guardOrders, setNotice]);

  const deleteOrder = useCallback((poNumber: string) => {
    if (!doc || !guardOrders()) return;
    push(deleteOrderOp(doc, poNumber, who));
    setNotice({ kind: "info", text: `PO ${poNumber} removed from the plan. Press Save changes to apply it in the database.` });
  }, [doc, push, who, guardOrders, setNotice]);

  const addConfirmation = useCallback((c: { poNumber: string; qty: number; prodDate: string | null; machineNo: number | null; note: string }): boolean => {
    if (!doc || !guardEdit()) return false;
    const r = addConfirmationOp(doc, c, who);
    if (r.error) { setNotice({ kind: "error", text: r.error }); return false; }
    push(r.doc);
    setNotice({ kind: "success", text: `Production confirmed: ${c.qty} m for PO ${c.poNumber}. Progress and remaining quantity were recalculated.` });
    return true;
  }, [doc, push, who, guardEdit, setNotice]);

  const removeConfirmation = useCallback((id: string) => {
    if (!doc || !guardEdit()) return;
    push(removeConfirmationOp(doc, id, who));
  }, [doc, push, who, guardEdit]);

  const updateDoc = useCallback((fn: (d: PlanDoc) => PlanDoc) => {
    if (!doc) return;
    push(fn(doc));
  }, [doc, push]);

  const recalc = useCallback(() => {
    if (!doc) return;
    setDoc({ ...doc });
    setNotice({ kind: "success", text: "Allocation recalculated from the current orders, uploads and settings." });
  }, [doc, setNotice]);

  const finishSave = useCallback(async (saved: PlanDoc, text: string, sent: PlanDoc, replace: boolean, silent: boolean) => {
    // Edits made while the save was running are kept: only what was actually sent is marked as saved.
    const changedMeanwhile = !replace && docRef.current !== sent && docRef.current !== null;
    setDoc(cur => {
      if (replace || !cur || cur === sent) return saved;
      const sentHist = new Set(sent.pendingHistory.map(h => h.id));
      return { ...carryServerFields(cur, saved), pendingHistory: cur.pendingHistory.filter(h => !sentHist.has(h.id)),
        pendingBatchIds: cur.pendingBatchIds.filter(id => sent.pendingBatchIds.indexOf(id) < 0), pendingRecordIds: cur.pendingRecordIds.filter(id => sent.pendingRecordIds.indexOf(id) < 0) };
    });
    setDirty(changedMeanwhile);
    setPendingUploads([]);
    if (!silent) setStack([]);
    failedDoc.current = null;
    try { localStorage.setItem(LAST_KEY, saved.id); if (!changedMeanwhile) sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
    await refreshPlans();
    if (!silent) setNotice({ kind: "success", text });
  }, [refreshPlans, setNotice]);

  const persist = useCallback(async (status: "draft" | "confirmed" | null, label: string, target?: PlanDoc, uploads?: NewUpload[], silent = false): Promise<boolean> => {
    const d = target ?? doc;
    if (!d) return false;
    if (lock.current) { if (!silent) setNotice({ kind: "info", text: "A save is already in progress - please wait a moment." }); return false; }
    lock.current = true;
    setBusy(true);
    try {
      const c = target ? computePlan(target) : comp;
      if (!c) return false;
      const saved = await savePlan(d, c, { who, status: status ?? d.status, uploads: uploads ?? pendingUploads, snapshotLabel: label });
      await finishSave(saved, status === "confirmed" ? `Plan confirmed and saved (version ${saved.version}).` : `Changes saved to the database (version ${saved.version}).`, d, Boolean(target), silent);
      return true;
    } catch (e) {
      failedDoc.current = d;
      setNotice({ kind: "error", text: `${silent ? "Auto-save failed" : "Could not save the plan"} - nothing was partially stored: ${errText(e)}` });
      return false;
    } finally { lock.current = false; setBusy(false); }
  }, [doc, comp, who, pendingUploads, finishSave, setNotice]);

  const save = useCallback((label?: string) => persist(null, label ?? "Saved changes"), [persist]);

  const setAutoSave = useCallback((v: boolean) => {
    setAutoSaveState(v);
    try { localStorage.setItem("wk-autosave", v ? "1" : "0"); } catch { /* ignore */ }
  }, []);

  // AUTO-SAVE: a moment after the last change the plan is written to the database (never for a plan that was not saved/confirmed yet).
  useEffect(() => {
    if (!autoSave || !dirty || !doc || doc.id === "" || busy || !canChangeMachines || failedDoc.current === doc) return;
    const id = window.setTimeout(() => { void persist(null, "", undefined, undefined, true); }, 2500);
    return () => window.clearTimeout(id);
  }, [autoSave, dirty, doc, busy, canChangeMachines, persist]);

  // Other devices / logins: when this window gets focus (and every minute while it is visible) check whether the plan changed in the database.
  const checkRemote = useCallback(async () => {
    const d = docRef.current;
    if (!d || d.id === "" || dirtyRef.current || lock.current) return;
    if (Date.now() - lastRemoteCheck.current < 15000) return;
    lastRemoteCheck.current = Date.now();
    try {
      const rv = await getPlanRowVersion(d.id);
      if (rv !== null && d.rowVersion !== null && rv !== d.rowVersion && !dirtyRef.current && !lock.current) {
        const fresh = await loadPlan(d.id, machines);
        setDoc(fresh);
        setNoticeState({ kind: "info", text: "This plan was changed from another device or login - the latest saved version is shown." });
      }
      void refreshPlans(false);
    } catch { /* offline: try again later */ }
  }, [machines, refreshPlans]);
  useEffect(() => {
    if (!enabled) return;
    const h = () => { if (document.visibilityState === "visible") void checkRemote(); };
    document.addEventListener("visibilitychange", h);
    window.addEventListener("focus", h);
    const t = window.setInterval(h, 60000);
    return () => { document.removeEventListener("visibilitychange", h); window.removeEventListener("focus", h); window.clearInterval(t); };
  }, [enabled, checkRemote]);

  const setUsersEditAll = useCallback(async (v: boolean) => {
    try { await saveUsersEditAll(v); setUsersEditAllState(v); setNotice({ kind: "success", text: v ? "Users can now edit every plan." : "Users can now edit only the plans they created." }); }
    catch (e) { setNotice({ kind: "error", text: errText(e) }); }
  }, [setNotice]);
  const confirm = useCallback(() => persist("confirmed", "Plan confirmed"), [persist]);
  const confirmUpload = useCallback(async (d: PlanDoc, uploads: NewUpload[]): Promise<boolean> => {
    const ok = await persist("confirmed", "Upload confirmed", d, uploads);
    // A PO->KO sheet that came with the order upload is merged into the global PO->KO table (upsert by PO), so later partial uploads and
    // this one can never disagree.
    const p = uploads.find(u => u.kind === "poko");
    if (ok && p) {
      try {
        const rowsIn = (p.payload as Array<{ poNumber: string; legacyNo: string }>).map(r => ({ po_number: r.poNumber, ko_number: r.legacyNo }));
        const batch = makeBatch({ kind: "po_ko", fileName: p.fileName, fileHash: p.clientId, rowsTotal: rowsIn.length, rowsApplied: rowsIn.length, rowsSkipped: 0, summary: { source: "order upload" }, who });
        await savePoKoMap(rowsIn, batch);
        const merged = await loadPoKoMap();
        if (merged.length) setDoc(prev => (prev ? { ...prev, poKo: merged } : prev));
      } catch (e) { setNotice({ kind: "warning", text: `The plan was saved, but the PO to KO table could not be updated: ${errText(e)}` }); }
    }
    return ok;
  }, [persist, who, setNotice]);

  const saveAsNewVersion = useCallback(async (): Promise<boolean> => {
    if (!doc) return false;
    if (!canUpload) { setNotice({ kind: "error", text: "Only admin and user accounts can create a new plan version." }); return false; }
    return persist("draft", "New version created", cloneAsNewVersion(doc, who), []);
  }, [doc, canUpload, who, persist, setNotice]);

  const setMachineHours = useCallback((machineNo: number, hours: 16 | 24 | null): boolean => {
    if (!doc || !guardEdit()) return false;
    const r = setMachineHoursOp(doc, machineNo, hours, who);
    if (r.overloaded && !window.confirm(`${r.message}\n\nApply this change anyway?`)) return false;
    push(r.doc);
    setNotice({ kind: r.overloaded ? "warning" : "success", text: `${r.message} Allocation, dates and machine capacity were recalculated. Press Save changes to store it.` });
    return true;
  }, [doc, push, who, guardEdit, setNotice]);

  const applyAllocationUpload = useCallback(async (items: AllocItem[], meta: { fileName: string; fileHash: string }): Promise<boolean> => {
    if (!doc) return false;
    if (!guardEdit()) return false;
    const updated = items.filter(i => i.status === "update").length;
    if (updated === 0) { setNotice({ kind: "warning", text: "Nothing to update: no valid machine change in this file." }); return false; }
    const counts: Record<string, number> = {};
    items.forEach(i => { counts[i.status] = (counts[i.status] ?? 0) + 1; });
    const batch = makeBatch({ kind: "machine_alloc", fileName: meta.fileName, fileHash: meta.fileHash, rowsTotal: items.length, rowsApplied: updated, rowsSkipped: items.length - updated, summary: counts, who });
    const next = attachBatch(applyMachineAllocation(doc, items, who), batch);
    return persist(null, "Machine allocation upload", next, []);
  }, [doc, who, guardEdit, persist, setNotice]);

  const applyProduction = useCallback(async (items: ProdItem[], meta: { mode: ProductionMode; date: string; fileName: string; fileHash: string; totalRows: number }): Promise<boolean> => {
    if (!doc) return false;
    if (!guardEdit()) return false;
    const r = applyProductionUpload(doc, items, meta, who);
    if (r.applied === 0) { setNotice({ kind: "warning", text: "Nothing to save: no valid production row in this file." }); return false; }
    return persist(null, `Production upload (${meta.mode})`, r.doc, []);
  }, [doc, who, guardEdit, persist, setNotice]);

  const savePoKo = useCallback(async (items: KoItem[], saveUnmatched: boolean, meta: { fileName: string; fileHash: string }): Promise<boolean> => {
    if (!doc) return false;
    if (!canUpload) { setNotice({ kind: "error", text: "Only admin and user accounts can upload the PO to KO mapping." }); return false; }
    const r = applyPoKo(doc, items, saveUnmatched);
    if (r.rows.length === 0) { setNotice({ kind: "info", text: "Nothing to save: every mapping in this file is already stored (or was rejected)." }); return true; }
    if (lock.current) { setNotice({ kind: "info", text: "Another save is in progress - please wait a moment." }); return false; }
    lock.current = true;
    setBusy(true);
    try {
      const counts: Record<string, number> = {};
      items.forEach(i => { counts[i.status] = (counts[i.status] ?? 0) + 1; });
      const batch = makeBatch({ kind: "po_ko", fileName: meta.fileName, fileHash: meta.fileHash, rowsTotal: items.length, rowsApplied: r.rows.length, rowsSkipped: items.length - r.rows.length, summary: counts, who });
      const res = await savePoKoMap(r.rows, batch);
      setDoc(prev => (prev ? { ...prev, poKo: r.doc.poKo } : prev)); // reference data: shown everywhere at once, not part of the unsaved plan changes
      setNotice({ kind: "success", text: `PO to KO saved: ${res.new} new, ${res.updated} updated, ${res.unchanged} unchanged${res.orders_updated ? `, ${res.orders_updated} order record(s) updated` : ""}.` });
      return true;
    } catch (e) {
      setNotice({ kind: "error", text: `Could not save the PO to KO mapping: ${errText(e)}` });
      return false;
    } finally { lock.current = false; setBusy(false); }
  }, [doc, canUpload, who, setNotice]);

  const queueUploads = useCallback((u: NewUpload[]) => { setPendingUploads(p => [...p, ...u]); }, []);

  const saveMachines = useCallback(async (list: MachineDef[]): Promise<boolean> => {
    try {
      await saveMachineMaster(list);
      setMachines(list);
      setNotice({ kind: "success", text: "Machine master saved. New plans use it; open plans keep the machine list they were created with until you recalculate." });
      return true;
    } catch (e) { setNotice({ kind: "error", text: errText(e) }); return false; }
  }, [setNotice]);

  const addMachineDowntime = useCallback(async (machineNo: number, start: string, end: string, reason: string) => {
    try {
      await addDowntime({ machineNo, start, end, reason });
      const dt = await loadDowntime();
      setDoc(d => (d ? { ...d, downtime: dt } : d));
    } catch (e) { setNotice({ kind: "error", text: errText(e) }); }
  }, [setNotice]);

  const deleteDowntime = useCallback(async (id: string) => {
    try {
      await removeDowntime(id);
      const dt = await loadDowntime();
      setDoc(d => (d ? { ...d, downtime: dt } : d));
    } catch (e) { setNotice({ kind: "error", text: errText(e) }); }
  }, [setNotice]);

  const value: PlanContextValue = {
    role, userId, who, canUpload, canConfirm, canChangeMachines, canEditOrders, canManageMachines, canManageUsers, machines, plans, doc, comp, loading, busy, dirty,
    canUndo: stack.length > 0, pendingUploads, notice, setNotice, refreshPlans, openPlan, reloadPlan, adoptDoc, changeMachine, undo, resetAuto, reorder, setSchedule, setPriority,
    setMachineHours, applyAllocationUpload, applyProduction, savePoKo, addOrder, updateOrder, deleteOrder, addConfirmation, removeConfirmation, updateDoc, recalc, save, confirm, saveAsNewVersion, confirmUpload, queueUploads,
    reloadMachines, saveMachines, addMachineDowntime, deleteDowntime, editBlockedReason, autoSave, setAutoSave, usersEditAll, setUsersEditAll
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
