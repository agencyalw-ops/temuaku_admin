"use client";

import { adminSeed } from "./data";

// PRD 07: modules without a backend keep their existing UI with read-only sample data
// and never report a mock success. Mutations return an actionable explanation instead.
export const simulationBlocked = "Mode simulasi: aksi ini belum terhubung ke server dan tidak menyimpan perubahan. Modul akan aktif pada fase berikutnya.";

function transact() {
  return { ok: false, message: simulationBlocked };
}

export function useAdminData() {
  return { data: adminSeed, transact };
}
