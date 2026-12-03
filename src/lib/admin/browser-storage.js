"use client";

import { useMemo, useSyncExternalStore } from "react";

const eventName = "temuaku:admin:storage";

function subscribe(listener) {
  window.addEventListener("storage", listener);
  window.addEventListener(eventName, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(eventName, listener);
  };
}

function read(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parse(raw, initialValue) {
  if (raw === null) return initialValue;
  try {
    return JSON.parse(raw) ?? initialValue;
  } catch {
    return initialValue;
  }
}

export function useBrowserStorage(key, initialValue) {
  const raw = useSyncExternalStore(subscribe, () => read(key), () => null);
  const value = useMemo(() => parse(raw, initialValue), [raw, initialValue]);

  function update(change) {
    try {
      const next = change(parse(read(key), initialValue));
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return false;
    }
    window.dispatchEvent(new Event(eventName));
    return true;
  }

  return [value, update];
}
