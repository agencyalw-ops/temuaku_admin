"use client";
import { useEffect, useSyncExternalStore } from "react";

// Client data cache shared by every admin page (stale-while-revalidate):
// - Returning to a page shows the last result immediately; no loading screen.
// - A result younger than freshMs is reused without any request.
// - Older results are shown at once and refreshed in the background.
// - Identical requests in flight are shared, so several components asking for the same path send one request.
// - Any successful change (POST/PUT/PATCH/DELETE) marks every cached result stale, so the next visit revalidates.
// The cache lives in page memory only; logout reloads the page, which clears it.
const freshMs = 2 * 60_000;
const maxEntries = 150;
const entries = new Map();
const listeners = new Set();
let generation = 0;

function emit() {
  for (const listener of listeners) listener();
}

function update(path, patch) {
  const next = { ...entries.get(path), ...patch };
  entries.delete(path);
  entries.set(path, next);
  while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  emit();
}

const isFresh = entry => Boolean(entry?.result && !entry.stale && Date.now() - entry.time < freshMs);

// Requests a page is waiting for. Background preloading pauses while any of these is open.
let foreground = 0;
function track(promise) {
  foreground++;
  promise.finally(() => { foreground--; scheduleBackground(); });
}

function fetchInto(path, { background = false } = {}) {
  const token = {};
  const started = generation;
  // A change made while this request was in flight may not be reflected in its answer: keep it stale.
  const settle = patch => {
    if (entries.get(path)?.token === token) update(path, { ...patch, time: Date.now(), stale: started !== generation, pending: false, promise: null });
  };
  const promise = adminRequest(path, { priority: background ? "low" : "high" }).then(
    result => settle({ result, error: undefined }),
    error => {
      // A failed preload is forgotten, so the page later asks again and shows its own error if any.
      if (background && !entries.get(path)?.result) { if (entries.get(path)?.token === token) { entries.delete(path); emit(); } return; }
      settle({ result: undefined, error });
    },
  );
  update(path, { pending: true, token, promise });
  return promise;
}

export function loadAdminResource(path, force = false) {
  const entry = entries.get(path);
  if (entry?.pending && !force) {
    // Already on its way (possibly as a preload): the page now waits for it, so hold the background queue.
    track(entry.promise);
    return;
  }
  if (!force && isFresh(entry)) return;
  track(fetchInto(path));
}

// Gradual background preloading: one low-priority request at a time, only while no page request is open,
// the tab is visible, and the browser is not in data-saver mode. Opening a page always goes first.
const background = { queue: [], timer: null, active: false };

function scheduleBackground(delay = 300) {
  if (background.timer || background.active || !background.queue.length || typeof window === "undefined") return;
  background.timer = window.setTimeout(runBackground, delay);
}

function runBackground() {
  background.timer = null;
  if (foreground > 0 || document.visibilityState === "hidden") return; // resumed by track() or visibilitychange
  const path = background.queue.shift();
  if (!path) return;
  const entry = entries.get(path);
  if (entry?.pending || isFresh(entry)) { scheduleBackground(0); return; }
  background.active = true;
  fetchInto(path, { background: true }).finally(() => { background.active = false; scheduleBackground(); });
}

export function preloadAdminResources(paths, { delay = 1500 } = {}) {
  if (typeof window === "undefined" || navigator.connection?.saveData) return;
  for (const path of paths) if (!background.queue.includes(path)) background.queue.push(path);
  if (!background.listening) {
    background.listening = true;
    document.addEventListener("visibilitychange", () => scheduleBackground());
  }
  scheduleBackground(delay);
}

// Canonical list path (page, limit, then filters) shared by list pages and the preloader so both hit one cache entry.
export function listPath(path, filters) {
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== "" && value !== undefined));
  return path + "?" + query;
}
export const listDefaults = (initial = {}) => ({ page: 1, limit: 20, ...initial });

// Read-only view of one cache entry (used by tests and diagnostics).
export const peekAdminResource = path => entries.get(path);

export function invalidateAdminCache() {
  generation++;
  for (const [path, entry] of entries) entries.set(path, { ...entry, stale: true });
  emit();
}

export async function adminRequest(path,{method="GET",body,signal,html=false,priority}={}) {
  const url=path.startsWith("/api/") ? path : "/api/admin/"+path;
  const response=await fetch(url,{
    method,signal,cache:"no-store",credentials:"same-origin",...(priority&&{priority}),
    headers:body===undefined?{}:{"Content-Type":"application/json"},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  if (method!=="GET"&&response.ok) invalidateAdminCache();
  if (response.status===204) return {};
  if (response.ok&&html) return response.text();
  const result=await response.json().catch(()=>null);
  if (!response.ok) {
    const message=result?.error?.message??"Permintaan belum berhasil.";
    throw Object.assign(new Error(message),{status:response.status,code:result?.error?.code,fields:result?.error?.fields});
  }
  return result;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAdminResource(path) {
  const entry=useSyncExternalStore(subscribe,()=>path?entries.get(path):undefined,()=>undefined);
  useEffect(()=>{ if (path) loadAdminResource(path); },[path]);
  return {
    data:entry?.result?.data,meta:entry?.result?.meta,error:entry?.result?undefined:entry?.error,
    updating:Boolean(path&&entry?.result&&entry.pending),
    loading:Boolean(path&&!entry?.result&&!entry?.error),
    // Explicit reloads (after an action) always go to the server.
    reload:()=>{ if (path) loadAdminResource(path,true); },
  };
}
