import { useSyncExternalStore } from "react";

export type Status = "todo" | "doing" | "done";
export const STATUSES: Status[] = ["todo", "doing", "done"];

export type Task = {
  id: string;
  text: string;
  status: Status;
  created_at: number;
  updated_at: number;
  deleted: boolean;
  dirty?: boolean;
};

export type User = { id: string; email: string; name: string | null; picture: string | null };

type State = {
  tasks: Task[];
  user: User | null;
  /** true once auth + first sync (or local fallback) finished */
  ready: boolean;
  syncing: boolean;
  online: boolean;
};

const K_TASKS = "fliq:tasks";
const K_OWNER = "fliq:owner";

const load = (): Task[] => {
  try { return JSON.parse(localStorage.getItem(K_TASKS) || "[]"); } catch { return []; }
};

let state: State = {
  tasks: load(),
  user: null,
  ready: false,
  syncing: false,
  online: typeof navigator === "undefined" ? true : navigator.onLine,
};
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  if (patch.tasks) {
    try { localStorage.setItem(K_TASKS, JSON.stringify(patch.tasks)); } catch {}
  }
  listeners.forEach((l) => l());
}

export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => sel(state),
  );
}
export const getState = () => state;

const uid = () =>
  (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

// ---------------- mutations (local first, then background sync) ----------------

export function addTasks(texts: string[]) {
  const now = Date.now();
  const fresh: Task[] = texts
    .map((t) => t.trim())
    .filter(Boolean)
    .map((text, i) => ({
      id: uid(), text, status: "todo", created_at: now + (texts.length - i), updated_at: now,
      deleted: false, dirty: true,
    }));
  if (!fresh.length) return [];
  set({ tasks: [...fresh, ...state.tasks] });
  scheduleSync();
  return fresh;
}

export function updateTask(id: string, patch: Partial<Pick<Task, "text" | "status" | "deleted">>) {
  const now = Date.now();
  set({
    tasks: state.tasks.map((t) =>
      t.id === id ? { ...t, ...patch, updated_at: Math.max(now, t.updated_at + 1), dirty: true } : t,
    ),
  });
  scheduleSync();
}

export function snapshot(id: string) {
  return state.tasks.find((t) => t.id === id);
}

/** Undo: put back a previous version of a task (it may already be purged locally). */
export function restoreTask(prev: Task) {
  const now = Date.now();
  const restored: Task = { ...prev, deleted: false, updated_at: Math.max(now, prev.updated_at + 2), dirty: true };
  const exists = state.tasks.some((t) => t.id === prev.id);
  const tasks = exists
    ? state.tasks.map((t) => (t.id === prev.id ? restored : t))
    : [...state.tasks, restored].sort((a, b) => b.created_at - a.created_at);
  set({ tasks });
  scheduleSync();
}

// ---------------- auth ----------------

export async function boot() {
  const minSkeleton = new Promise((r) => setTimeout(r, 450));
  try {
    const res = await fetchWithTimeout("/api/me", {}, 4000);
    const { user } = (await res.json()) as { user: User | null };
    adoptUser(user);
    if (user) await sync();
  } catch {
    // offline or slow network: keep working locally
  }
  await minSkeleton;
  set({ ready: true });
}

function adoptUser(user: User | null) {
  const owner = localStorage.getItem(K_OWNER);
  if (user) {
    if (owner && owner !== user.id) {
      // Another account's cache: never mix data between accounts.
      set({ tasks: [] });
    } else if (!owner) {
      // Anonymous memos written before signing in are uploaded into this account.
      set({ tasks: state.tasks.map((t) => ({ ...t, dirty: true })) });
    }
    localStorage.setItem(K_OWNER, user.id);
  }
  set({ user });
}

export function login() {
  location.href = "/api/auth/login";
}

export async function logout() {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  localStorage.removeItem(K_OWNER);
  set({ user: null, tasks: [] });
}

// ---------------- sync ----------------

let timer: ReturnType<typeof setTimeout> | undefined;
let inflight: Promise<void> | null = null;
let again = false;

export function scheduleSync(delay = 500) {
  if (!state.user) return;
  clearTimeout(timer);
  timer = setTimeout(() => { void sync(); }, delay);
}

export async function sync(): Promise<void> {
  if (!state.user) return;
  if (inflight) { again = true; return inflight; }
  inflight = (async () => {
    set({ syncing: true });
    try {
      const sent = state.tasks.filter((t) => t.dirty);
      const sentVersion = new Map(sent.map((t) => [t.id, t.updated_at]));
      const res = await fetchWithTimeout("/api/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          since: 0,
          changes: sent.map(({ dirty: _d, ...t }) => t),
        }),
      }, 10000);
      if (res.status === 401) { set({ user: null }); return; }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { tasks: Task[] };

      const local = new Map(state.tasks.map((t) => [t.id, t]));
      for (const t of state.tasks) {
        // acknowledged: unchanged since we sent it
        if (t.dirty && sentVersion.get(t.id) === t.updated_at) local.set(t.id, { ...t, dirty: false });
      }
      for (const s of data.tasks) {
        const l = local.get(s.id);
        if (!l || (!l.dirty && s.updated_at >= l.updated_at) || s.updated_at > l.updated_at) {
          local.set(s.id, { ...s, deleted: !!s.deleted, dirty: false });
        }
      }
      // Purge acknowledged tombstones locally.
      const tasks = [...local.values()].filter((t) => !(t.deleted && !t.dirty));
      tasks.sort((a, b) => b.created_at - a.created_at);
      set({ tasks, online: true });
    } catch {
      set({ online: navigator.onLine });
    } finally {
      set({ syncing: false });
      inflight = null;
      if (again) { again = false; scheduleSync(50); }
    }
  })();
  return inflight;
}

export async function aiSplit(text: string): Promise<string[]> {
  const res = await fetchWithTimeout("/api/ai/split", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  }, 30000);
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as { tasks: string[] }).tasks;
}

function fetchWithTimeout(url: string, init: RequestInit, ms: number) {
  const ctl = new AbortController();
  const id = setTimeout(() => ctl.abort(), ms);
  return fetch(url, { ...init, signal: ctl.signal, credentials: "same-origin" }).finally(() =>
    clearTimeout(id),
  );
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => { set({ online: true }); scheduleSync(0); });
  window.addEventListener("offline", () => set({ online: false }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleSync(0);
  });
  setInterval(() => { if (document.visibilityState === "visible") scheduleSync(0); }, 30000);
  // other tabs
  window.addEventListener("storage", (e) => {
    if (e.key === K_TASKS) state = { ...state, tasks: load() }, listeners.forEach((l) => l());
  });
}
