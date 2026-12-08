"use client";
import { listDefaults, listPath } from "./request.js";

// First screen of every admin page, in menu order. Each path must equal the one the page itself requests
// (list pages go through listPath with the same defaults as useList), otherwise the preload is never used.
// Settings is left out on purpose: it checks live connections and should always be fresh.
const list = (path, initial) => listPath(path, listDefaults(initial));

export const adminPreloadPaths = [
  "dashboard",
  list("templates"),
  "categories?limit=100&sort=name",
  list("invitations"),
  list("orders"),
  list("manual-orders"),
  list("payments"),
  list("refunds", { status: "REQUESTED" }),
  list("vouchers"),
  list("categories", { sort: "name" }),
  list("bundles"),
  "collection",
  list("templates", { status: "PUBLISHED", limit: 12 }),
  "templates?status=PUBLISHED&limit=1",
  list("storage/sessions"),
  list("audit-logs"),
];
