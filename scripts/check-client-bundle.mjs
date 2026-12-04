// PRD 02: server credentials must never reach the browser. Run after `next build`.
// Scans every file the browser can download (static chunks, prerendered HTML/RSC) for server-only values
// and well-known secret markers. Prints only the file and the variable name, never the value.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
if (existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));

const serverOnly = ["SUPABASE_SECRET_KEY", "DATABASE_URL", "DIRECT_URL", "SHADOW_DATABASE_URL", "DEMO_ACTOR_ID"];
const needles = [];
for (const name of serverOnly) {
  const value = process.env[name];
  if (!value || value.length < 8) continue;
  needles.push([name, value]);
  if (/^postgres(ql)?:\/\//.test(value)) {
    const password = URL.parse(value)?.password;
    if (password && password.length >= 6) needles.push([name + " password", decodeURIComponent(password)]);
  }
}
const markers = [["Supabase secret key prefix", "sb_secret_"], ["PostgreSQL connection string", "postgresql://"],
  ["service_role JWT claim", "\"role\":\"service_role\""]];

const targets = [path.join(root, ".next", "static"), path.join(root, ".next", "server", "app")];
if (!existsSync(targets[0])) {
  console.error("Run `npm run build` first: .next/static was not found.");
  process.exit(2);
}

function* files(directory) {
  if (!existsSync(directory)) return;
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) yield* files(full);
    // Server bundles are never sent to the browser; only prerendered HTML/RSC payloads are.
    else if (directory.startsWith(targets[0]) || /\.(html|rsc|body|meta)$/.test(entry)) yield full;
  }
}

const findings = [];
let scanned = 0;
for (const target of targets) {
  for (const file of files(target)) {
    const text = readFileSync(file, "latin1");
    scanned++;
    for (const [name, value] of [...needles, ...markers]) {
      if (text.includes(value)) findings.push(path.relative(root, file) + " :: " + name);
    }
  }
}

if (findings.length) {
  console.error("Server credentials found in browser-visible build output:\n" + [...new Set(findings)].join("\n"));
  process.exit(1);
}
console.log(JSON.stringify({ scannedFiles: scanned, checkedVariables: needles.map(([name]) => name), result: "no credentials in client output" }));
