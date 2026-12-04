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

export function loadAdminResource(path, force = false) {
  const entry = entries.get(path);
  if (entry?.pending && !force) return;
  if (!force && entry?.result && !entry.stale && Date.now() - entry.time < freshMs) return;
  const token = {};
  const started = generation;
  update(path, { pending: true, token });
  // A change made while this request was in flight may not be reflected in its answer: keep it stale.
  const settle = patch => {
    if (entries.get(path)?.token === token) update(path, { ...patch, time: Date.now(), stale: started !== generation, pending: false });
  };
  adminRequest(path).then(result => settle({ result, error: undefined }), error => settle({ result: undefined, error }));
}

// Read-only view of one cache entry (used by tests and diagnostics).
export const peekAdminResource = path => entries.get(path);

export function invalidateAdminCache() {
  generation++;
  for (const [path, entry] of entries) entries.set(path, { ...entry, stale: true });
  emit();
}

export async function adminRequest(path,{method="GET",body,signal,html=false}={}) {
  const url=path.startsWith("/api/") ? path : "/api/admin/"+path;
  const response=await fetch(url,{
    method,signal,cache:"no-store",credentials:"same-origin",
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
