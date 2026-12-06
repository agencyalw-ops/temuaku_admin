import { createInterface } from "node:readline/promises";

// Tests the CRON_SECRET setup of the maintenance worker (/api/internal/jobs) from this computer.
//
//   npm run cron:check            checks only: is the secret set on the server and does it match? (no job runs)
//   npm run cron:check -- --run   also runs one worker batch, like the hourly GitHub Actions run
//
// The secret is read from CRON_SECRET (or USER_WORKER_SECRET) in the environment, otherwise asked for here. It is never
// printed, written to a file or sent anywhere but the worker URL. JOBS_URL overrides the production URL.
// (Exit codes go through process.exitCode: process.exit() right after fetch() can abort Node on Windows.)
const reasons = {
  WORKER_NOT_CONFIGURED: "CRON_SECRET belum ada di Vercel, atau sudah diisi tapi belum Redeploy.",
  WORKER_SECRET_TOO_SHORT: "CRON_SECRET di Vercel kurang dari 32 karakter. Ganti nilainya, lalu Redeploy.",
  UNAUTHENTICATED: "CRON_SECRET yang Anda masukkan BEDA dengan yang di Vercel (cek spasi/kutip, atau Redeploy setelah mengganti).",
  SERVICE_UNAVAILABLE: "Secret cocok, tetapi worker gagal berjalan. Lihat log Vercel (\"worker unavailable\").",
};

process.exitCode = await main();

async function main() {
  const url = new URL(process.env.JOBS_URL || "https://temuakuadmin.vercel.app/api/internal/jobs");
  const run = process.argv.includes("--run");

  let secret = (process.env.CRON_SECRET || process.env.USER_WORKER_SECRET || "").trim();
  if (!secret) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    secret = (await rl.question("Tempel CRON_SECRET (sama dengan di Vercel): ")).trim();
    rl.close();
  }
  if (!secret) return fail("CRON_SECRET kosong.");
  if (secret.length < 32) return fail(`CRON_SECRET yang Anda masukkan ${secret.length} karakter; minimal 32.`);

  if (!run) url.searchParams.set("check", "1");
  console.log(`${run ? "Menjalankan worker" : "Memeriksa"}: ${url.origin}${url.pathname}`);

  let response;
  try {
    response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(90_000) });
  } catch (error) {
    return fail(`Server tidak bisa dihubungi (${error?.cause?.code || error?.name || "error"}).`);
  }
  const body = await response.json().catch(() => null);
  const code = body?.error?.code;

  if (response.ok && (run || body?.data?.check === "ok")) {
    console.log(run ? "OK: worker berjalan. Hasil:" : "OK: CRON_SECRET di server sudah diatur dan cocok dengan yang Anda masukkan.");
    if (run) console.log(JSON.stringify(body?.data, null, 2));
    else console.log("Langkah berikutnya: isi nilai yang sama di GitHub > Settings > Secrets and variables > Actions > CRON_SECRET,\nlalu jalankan workflow \"User jobs\" (mode check) dari tab Actions.");
    return 0;
  }
  // A server without check mode ignores ?check=1 and runs a batch: the secret matched, but the deploy is old.
  if (response.ok) return fail("Secret cocok, tetapi server masih versi lama (worker sempat dijalankan). Redeploy admin di Vercel.");
  return fail(`HTTP ${response.status}${code ? ` ${code}` : ""}: ${reasons[code] || "Jawaban tidak dikenal."}`);
}

function fail(message) {
  console.error(`GAGAL: ${message}`);
  return 1;
}
