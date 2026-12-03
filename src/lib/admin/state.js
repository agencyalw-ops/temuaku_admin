"use client";

import { useBrowserStorage } from "./browser-storage";
import { adminSeed } from "./data";

export function useAdminData() {
  const [data, update] = useBrowserStorage("temuaku:admin:demo:v1", adminSeed);

  function transact(operation) {
    let issue = "";
    const ok = update((latest) => {
      try {
        return operation(latest);
      } catch (error) {
        issue = error.message;
        throw error;
      }
    });
    return { ok, message: issue || (ok ? "Perubahan simulasi tersimpan." : "Perubahan tidak dapat disimpan di browser.") };
  }

  return { data, transact };
}
