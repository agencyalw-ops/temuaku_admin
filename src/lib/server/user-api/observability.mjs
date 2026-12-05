// User Backend PRD §15: logging and operational metrics.
// - Logs are structured (one JSON line) and redacted: tokens, secrets, signatures, passwords, e-mail addresses,
//   personalization content and payloads never reach the log. Identifiers (requestId, orderId, attemptRef, codes) stay.
// - Metrics are always derived from the database (never from counters in memory), so every instance reports the same
//   numbers. alerts() turns them into actionable warnings for the worker/monitoring endpoint (§16).

const secretKey = /token|secret|password|passwd|authorization|signature|cookie|api[-_]?key|server[-_]?key|credential/i;
const personalKey = /email|phone|personali[sz]ation|^values$|payload|^body$|reason|address|full_?name|display_?name|_name$/i;
const emailPattern = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const bearerPattern = /\b(Bearer\s+)?[\w-]{20,}\.[\w-]{20,}\.[\w-]{10,}\b/g;

// Returns a copy safe to log. Unknown nested objects are summarized, long strings are cut.
export function redactLog(value, depth = 0) {
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return value.replace(bearerPattern, "[token]").replace(emailPattern, "[email]").slice(0, 300);
  if (value instanceof Error) return { name: value.name, code: value.code, message: redactLog(value.message) };
  if (depth > 2) return "[object]";
  if (Array.isArray(value)) return value.slice(0, 20).map(item => redactLog(item, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, item]) => [key,
      secretKey.test(key) ? "[redacted]" : personalKey.test(key) ? "[personal]" : redactLog(item, depth + 1)]));
  }
  return String(value);
}

// Logger with the console-like shape used by the services: log.error(message, fields).
export function createLogger(label, sink = console) {
  const write = level => (message, fields = {}) => {
    const line = JSON.stringify({ level, label, message: redactLog(String(message)), ...redactLog(fields), at: new Date().toISOString() });
    (level === "error" ? sink.error : level === "warn" ? sink.warn : sink.log).call(sink, line);
  };
  return { error: write("error"), warn: write("warn"), info: write("info") };
}

const queries = {
  payments: `SELECT
      count(*) FILTER (WHERE o.status='PENDING' AND o.created_at < clock_timestamp() - interval '24 hours')::int AS stale_pending_orders,
      (SELECT count(*) FROM public.payment_attempts WHERE status IN ('CREATING','AMBIGUOUS'))::int AS ambiguous_attempts,
      (SELECT count(*) FROM public.payment_attempts WHERE status IN ('CREATING','AMBIGUOUS','OPEN') AND expires_at < clock_timestamp())::int AS overdue_attempts,
      (SELECT count(*) FROM public.payment_events WHERE processing_status='FAILED')::int AS failed_webhooks,
      (SELECT extract(epoch FROM clock_timestamp() - min(received_at))::int FROM public.payment_events WHERE processing_status='FAILED') AS oldest_failed_webhook_seconds,
      (SELECT count(*) FROM public.payment_events WHERE last_error IN ('AMOUNT_MISMATCH','DUPLICATE_SETTLEMENT','LATE_SETTLEMENT'))::int AS manual_review_payments,
      (SELECT count(*) FROM public.orders x WHERE x.order_type='EXTENSION' AND x.status='PAID'
         AND NOT EXISTS (SELECT 1 FROM public.invitation_extensions e WHERE e.order_id=x.id))::int AS unapplied_extensions
    FROM public.orders o`,
  uploads: `SELECT
      count(*) FILTER (WHERE status='PENDING' AND expires_at < clock_timestamp())::int AS expired_pending_uploads,
      count(*) FILTER (WHERE status='PENDING')::int AS pending_uploads
    FROM public.customer_media_uploads`,
  storage: `SELECT
      count(*) FILTER (WHERE status IN ('PENDING','RUNNING'))::int AS pending_jobs,
      count(*) FILTER (WHERE status='FAILED')::int AS failed_jobs,
      coalesce(extract(epoch FROM clock_timestamp() - min(created_at) FILTER (WHERE status IN ('PENDING','RUNNING')))::int, 0) AS oldest_pending_job_seconds
    FROM public.storage_jobs`,
  lifecycle: `SELECT
      count(*) FILTER (WHERE status='ACTIVE' AND expired_at <= clock_timestamp())::int AS expiry_lagging,
      count(*) FILTER (WHERE status='DRAFT' AND first_published_at IS NULL AND activation_deadline <= clock_timestamp())::int AS activation_lagging,
      count(*) FILTER (WHERE status <> 'PURGED' AND purge_at IS NOT NULL AND purge_at < clock_timestamp() - interval '1 day')::int AS purge_overdue,
      count(*) FILTER (WHERE status='ACTIVE' AND is_published)::int AS live_invitations
    FROM public.invitations`,
  refunds: `SELECT
      count(*) FILTER (WHERE status IN ('REQUESTED','APPROVED','PROCESSING'))::int AS open_refunds,
      count(*) FILTER (WHERE status='FAILED')::int AS failed_refunds,
      coalesce(extract(epoch FROM clock_timestamp() - min(created_at) FILTER (WHERE status IN ('REQUESTED','APPROVED','PROCESSING')))::int, 0) AS oldest_open_refund_seconds
    FROM public.refunds`,
};

const camel = name => name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());

export async function operationalMetrics(db) {
  const result = { generatedAt: new Date().toISOString() };
  for (const [group, sql] of Object.entries(queries)) {
    const { rows: [row] } = await db.query(sql);
    result[group] = Object.fromEntries(Object.entries(row).map(([key, value]) => [camel(key), value === null ? 0 : Number(value)]));
  }
  return result;
}

// Thresholds are conservative defaults; anything listed needs a person to look at it.
export function alerts(metrics) {
  const list = [];
  const add = (condition, code, message) => { if (condition) list.push({ code, message }); };
  add(metrics.payments.manualReviewPayments > 0, "PAYMENT_MANUAL_REVIEW", "Ada pembayaran (selisih nominal, ganda, atau terlambat) yang perlu ditinjau.");
  add(metrics.payments.unappliedExtensions > 0, "EXTENSION_NOT_APPLIED", "Ada perpanjangan terbayar yang belum diterapkan.");
  add(metrics.payments.failedWebhooks > 0 && metrics.payments.oldestFailedWebhookSeconds > 3600, "WEBHOOK_BACKLOG", "Notifikasi Midtrans gagal lebih dari 1 jam.");
  add(metrics.payments.overdueAttempts > 0, "PAYMENT_RECONCILE_LAG", "Ada sesi pembayaran lewat waktu yang belum direkonsiliasi.");
  add(metrics.storage.failedJobs > 0, "STORAGE_JOB_FAILED", "Ada job Storage yang gagal permanen.");
  add(metrics.storage.oldestPendingJobSeconds > 6 * 3600, "STORAGE_QUEUE_AGE", "Antrian job Storage tertahan lebih dari 6 jam.");
  add(metrics.uploads.expiredPendingUploads > 0, "UPLOAD_CLEANUP_LAG", "Ada reservasi upload kedaluwarsa yang belum dibersihkan.");
  add(metrics.lifecycle.expiryLagging + metrics.lifecycle.activationLagging > 0, "LIFECYCLE_JOB_LAG", "Job kedaluwarsa belum berjalan (akses publik tetap aman karena dicek per permintaan).");
  add(metrics.lifecycle.purgeOverdue > 0, "PURGE_OVERDUE", "Ada undangan yang melewati jadwal purge.");
  add(metrics.refunds.failedRefunds > 0, "REFUND_FAILED", "Ada refund gagal yang perlu ditinjau.");
  add(metrics.refunds.oldestOpenRefundSeconds > 3 * 24 * 3600, "REFUND_AGE", "Ada refund terbuka lebih dari 3 hari.");
  return list;
}
