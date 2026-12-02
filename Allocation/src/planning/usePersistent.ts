import { useCallback, useState } from "react";

// UI state that must survive a change of sidebar page (and, when `persist` is true, a browser refresh).
// A page component is unmounted when you leave it, so its useState is lost; this keeps the value in module memory
// (lives as long as the app is open) and, optionally, in sessionStorage (lives as long as the browser tab).
const cache = new Map<string, unknown>();

export function usePersistentState<T>(key: string, initial: T, persist = true): [T, (v: T | ((p: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    if (cache.has(key)) return cache.get(key) as T;
    if (persist) {
      try {
        const raw = sessionStorage.getItem(key);
        if (raw !== null) { const parsed = JSON.parse(raw) as T; cache.set(key, parsed); return parsed; }
      } catch { /* ignore broken storage */ }
    }
    return initial;
  });
  const set = useCallback((n: T | ((p: T) => T)) => {
    setValue(prev => {
      const next = typeof n === "function" ? (n as (p: T) => T)(prev) : n;
      cache.set(key, next);
      if (persist) { try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* quota: memory copy is still kept */ } }
      return next;
    });
  }, [key, persist]);
  return [value, set];
}

export function clearPersistentState(prefix: string) {
  Array.from(cache.keys()).forEach(k => { if (k.startsWith(prefix)) cache.delete(k); });
  try {
    const rm: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); if (k && k.startsWith(prefix)) rm.push(k); }
    rm.forEach(k => sessionStorage.removeItem(k));
  } catch { /* ignore */ }
}
