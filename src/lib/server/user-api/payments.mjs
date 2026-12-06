// User Backend PRD §06: payment attempts, verified webhook and reconciliation (Midtrans Snap).
// Rules:
// - Entitlement comes only from a gateway result fetched server-side from the status API (never from the browser or
//   the webhook JSON alone), with the amount and order identity matched, inside confirm_order_payment.
// - Network calls never run inside a database transaction. Attempts are recorded before Snap is called (CREATING);
//   a timeout leaves them AMBIGUOUS and they are reconciled through the status API before any new attempt.
// - While an attempt is payable no second chargeable transaction is created. Retries after an expired/failed attempt
//   use a new attempt reference (merchant ref + "-n") that maps to the same order.
// - Replays and out-of-order events are idempotent; a paid order is never downgraded by a stale event.
import { z } from "zod";
import { UserError } from "./http.mjs";
import { GatewayError, classifyTransaction, grossAmount, snapScripts, validSignature } from "./midtrans.mjs";

const openStates = ["CREATING", "AMBIGUOUS", "OPEN"];
const minimumWindowMinutes = 15;
const notificationFields = ["order_id", "transaction_id", "transaction_status", "status_code", "gross_amount", "payment_type",
  "fraud_status", "transaction_time", "settlement_time", "currency", "status_message", "merchant_id"];

export const notification = z.object({
  order_id: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/),
  status_code: z.string().regex(/^\d{3}$/),
  gross_amount: z.string().max(32),
  signature_key: z.string().max(256),
  transaction_status: z.string().max(40),
  transaction_id: z.string().max(100).optional(),
}).passthrough();

export function redact(payload) {
  return Object.fromEntries(notificationFields.filter(key => typeof payload?.[key] === "string").map(key => [key, payload[key].slice(0, 200)]));
}

// Midtrans reports local Jakarta time ("2026-12-05 10:00:00"). Future or unreadable times fall back to now.
export function gatewayTime(value, now = new Date()) {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(value ?? "");
  const parsed = match ? new Date(match[1] + "T" + match[2] + "+07:00") : null;
  return parsed && !Number.isNaN(parsed.getTime()) && parsed <= new Date(now.getTime() + 5 * 60_000) ? parsed : now;
}

const unavailable = () => new UserError("PAYMENT_UNAVAILABLE", "Layanan pembayaran sedang tidak tersedia. Coba lagi beberapa saat lagi.");

// gateway: createMidtrans(...) or null when payments are not configured. finishUrl(orderId): Snap return page.
export function createPaymentService({ transact, gateway, finishUrl = () => undefined, log = console }) {
  async function lockOrder(db, orderId, owner) {
    const { rows: [order] } = await db.query(
      `SELECT *, clock_timestamp() AS now FROM public.orders WHERE id=$1 ${owner ? "AND user_id=$2" : ""} FOR UPDATE`,
      owner ? [orderId, owner] : [orderId],
    );
    if (!order) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
    return order;
  }

  // Applies one authoritative gateway transaction (or its absence) to an attempt. Runs inside a transaction; lock
  // order: order row, then attempt row (confirm_order_payment takes the same order lock).
  async function applyStatus(db, attemptRef, transaction, { abandonIfMissing = false } = {}) {
    const { rows: [found] } = await db.query("SELECT order_id FROM public.payment_attempts WHERE attempt_ref=$1", [attemptRef]);
    if (!found) return { outcome: "UNKNOWN_ATTEMPT" };
    const order = await lockOrder(db, found.order_id);
    const { rows: [attempt] } = await db.query("SELECT * FROM public.payment_attempts WHERE attempt_ref=$1 FOR UPDATE", [attemptRef]);
    const result = { outcome: "UNCHANGED", orderId: order.id };

    if (!transaction) {
      const lapsed = attempt.status === "OPEN" && new Date(attempt.expires_at) <= order.now;
      if ((abandonIfMissing && ["CREATING", "AMBIGUOUS"].includes(attempt.status)) || lapsed) {
        await db.query("UPDATE public.payment_attempts SET status='EXPIRED', last_checked_at=clock_timestamp(), updated_at=clock_timestamp() WHERE id=$1", [attempt.id]);
        return { ...result, outcome: "ABANDONED" };
      }
      await db.query("UPDATE public.payment_attempts SET last_checked_at=clock_timestamp() WHERE id=$1", [attempt.id]);
      return { ...result, outcome: "MISSING" };
    }

    const amount = grossAmount(transaction.gross_amount);
    const outcome = classifyTransaction(transaction);
    await db.query(
      `UPDATE public.payment_attempts SET gateway_status=$2, gateway_transaction_id=coalesce(gateway_transaction_id,$3),
         last_checked_at=clock_timestamp(), updated_at=clock_timestamp() WHERE id=$1`,
      [attempt.id, transaction.transaction_status, transaction.transaction_id ?? null],
    );
    if (amount === null || amount !== BigInt(attempt.amount_idr) || amount !== BigInt(order.amount_idr)
        || (transaction.currency && transaction.currency !== "IDR")) {
      log.error("payment amount mismatch", { attemptRef, orderId: order.id });
      return { ...result, outcome: "AMOUNT_MISMATCH" };
    }

    if (outcome === "PAID") {
      if (attempt.status === "SETTLED") return { ...result, outcome: "REPLAYED" };
      await db.query("SAVEPOINT settle");
      try {
        const { rows: [paid] } = await db.query(
          "SELECT * FROM public.confirm_order_payment($1,$2,$3,$4,$5,$6)",
          [order.id, transaction.transaction_id, transaction.payment_type ?? null, transaction.transaction_status, amount.toString(),
            gatewayTime(transaction.settlement_time ?? transaction.transaction_time, order.now).toISOString()],
        );
        await db.query("RELEASE SAVEPOINT settle");
        await db.query("UPDATE public.payment_attempts SET status='SETTLED', updated_at=clock_timestamp() WHERE id=$1", [attempt.id]);
        // Another attempt of this order may still be open in the gateway; it is closed locally (never charged twice
        // here; a second settlement elsewhere becomes DUPLICATE_SETTLEMENT for manual review).
        await db.query(
          `UPDATE public.payment_attempts SET status='CANCELLED', updated_at=clock_timestamp()
           WHERE order_id=$1 AND id<>$2 AND status = ANY($3)`, [order.id, attempt.id, openStates],
        );
        // Bought from the cart: the line goes, unless the customer changed it while paying (revision moved on).
        if (!paid.replayed) {
          await db.query(
            `DELETE FROM public.cart_items c USING public.order_origins o
             WHERE o.order_id=$1 AND c.id=o.cart_item_id AND c.revision=o.cart_item_revision`, [order.id],
          );
        }
        if (order.order_type === "EXTENSION" && !paid.extension_applied && !paid.replayed) {
          // Paid, but the invitation became ineligible (trashed, purged, template removed) before settlement. The payment
          // stays recorded; an admin applies the extension manually or decides the compensation (PRD §12).
          log.error("paid extension not applied; manual review", { attemptRef, orderId: order.id });
        }
        return { ...result, outcome: paid.replayed ? "REPLAYED" : "PAID", invitationId: paid.invitation_id, extensionApplied: paid.extension_applied };
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT settle");
        if (error.code === "23505") {
          log.error("duplicate settlement needs manual review", { attemptRef, orderId: order.id });
          await db.query("UPDATE public.payment_attempts SET status='SETTLED', updated_at=clock_timestamp() WHERE id=$1", [attempt.id]);
          return { ...result, outcome: "DUPLICATE_SETTLEMENT" };
        }
        if (error.code === "23514") {
          // Paid after the order expired/cancelled: money is kept on record for manual review (policy open, PRD §21).
          log.error("late settlement needs manual review", { attemptRef, orderId: order.id, status: order.status });
          await db.query("UPDATE public.payment_attempts SET status='SETTLED', updated_at=clock_timestamp() WHERE id=$1", [attempt.id]);
          return { ...result, outcome: "LATE_SETTLEMENT" };
        }
        throw error;
      }
    }
    if (attempt.status === "SETTLED") return { ...result, outcome: "STALE" };
    const next = { PENDING: "OPEN", FAILED: "FAILED", CANCELLED: "CANCELLED", EXPIRED: "EXPIRED" }[outcome];
    if (next && next !== attempt.status) {
      await db.query("UPDATE public.payment_attempts SET status=$2, updated_at=clock_timestamp() WHERE id=$1", [attempt.id, next]);
    }
    return { ...result, outcome };
  }

  async function lookup(attemptRef) {
    if (!gateway) throw unavailable();
    try {
      return await gateway.status(attemptRef);
    } catch (error) {
      if (error instanceof GatewayError) throw unavailable();
      throw error;
    }
  }

  async function reconcileAttempt(attemptRef, options) {
    const transaction = await lookup(attemptRef);
    return transact(db => applyStatus(db, attemptRef, transaction, options));
  }

  async function paymentView(db, orderId) {
    const { rows: [attempt] } = await db.query(
      `SELECT attempt_ref, status, gateway_status, snap_token, redirect_url, expires_at FROM public.payment_attempts
       WHERE order_id=$1 ORDER BY attempt_number DESC LIMIT 1`, [orderId],
    );
    const { rows: [order] } = await db.query("SELECT status FROM public.orders WHERE id=$1", [orderId]);
    const { rows: [invitation] } = await db.query("SELECT id FROM public.invitations WHERE initial_order_id=$1", [orderId]);
    const open = attempt?.status === "OPEN";
    return {
      orderId, status: order.status, invitationId: invitation?.id ?? null,
      attempt: attempt ? {
        reference: attempt.attempt_ref, status: attempt.status, gatewayStatus: attempt.gateway_status, expiresAt: attempt.expires_at,
        token: open ? attempt.snap_token : null, redirectUrl: open ? attempt.redirect_url : null,
        // Snap popup on the customer site (Snap.js). Absent without a client key: the app redirects to redirectUrl.
        snap: open && attempt.snap_token && gateway?.clientKey
          ? { clientKey: gateway.clientKey, environment: gateway.environment, scriptUrl: snapScripts[gateway.environment] } : null,
      } : null,
    };
  }

  // Returns the payable Snap session of an order, creating one only when no attempt can still be paid.
  async function startPayment(actor, orderId) {
    if (!gateway) throw unavailable();
    for (let round = 0; round < 3; round++) {
      const plan = await transact(async db => {
        const order = await lockOrder(db, orderId, actor.id);
        if (order.status === "PAID") return { done: await paymentView(db, order.id) };
        if (order.status !== "PENDING") throw new UserError("INVALID_STATE", "Pesanan ini sudah tidak dapat dibayar.");
        const { rows: [open] } = await db.query(
          "SELECT *, updated_at < clock_timestamp() - interval '2 minutes' AS stale FROM public.payment_attempts WHERE order_id=$1 AND status = ANY($2) FOR UPDATE",
          [order.id, openStates],
        );
        if (open?.status === "OPEN" && open.snap_token && new Date(open.expires_at) > new Date(order.now.getTime() + 60_000)) {
          return { done: await paymentView(db, order.id) };
        }
        if (open?.status === "OPEN" && !open.snap_token && new Date(open.expires_at) > order.now) {
          throw new UserError("PAYMENT_PENDING", "Pembayaran sedang diproses. Ikuti instruksi pembayaran yang sudah Anda pilih.");
        }
        if (open?.status === "CREATING" && !open.stale) {
          throw new UserError("PAYMENT_PENDING", "Pembayaran sedang disiapkan. Coba lagi sebentar.");
        }
        if (open) return { check: open.attempt_ref };

        const { rows: [window] } = await db.query(
          `SELECT floor(extract(epoch FROM ($1::timestamptz + make_interval(mins => public.platform_setting_integer('order.pending_ttl_minutes', 1440, 15, 10080))
             - clock_timestamp())) / 60)::integer AS minutes`, [order.created_at],
        );
        if (window.minutes < minimumWindowMinutes) {
          throw new UserError("INVALID_STATE", "Waktu pembayaran pesanan ini sudah habis. Silakan buat pesanan baru.");
        }
        const { rows: [{ next }] } = await db.query(
          "SELECT coalesce(max(attempt_number), 0) + 1 AS next FROM public.payment_attempts WHERE order_id=$1", [order.id],
        );
        if (next > 20) throw new UserError("LIMIT_REACHED", "Batas percobaan pembayaran tercapai. Silakan buat pesanan baru.");
        const { rows: [attempt] } = await db.query(
          `INSERT INTO public.payment_attempts (order_id, attempt_number, attempt_ref, amount_idr, expires_at)
           VALUES ($1,$2,$3,$4, clock_timestamp() + make_interval(mins => $5)) RETURNING *`,
          [order.id, next, order.merchant_order_ref + "-" + next, order.amount_idr, window.minutes],
        );
        return { create: { attempt, order, minutes: window.minutes } };
      });
      if (plan.done) return plan.done;
      if (plan.check) {
        await reconcileAttempt(plan.check, { abandonIfMissing: true });
        continue;
      }

      const { attempt, order, minutes } = plan.create;
      try {
        const snap = await gateway.createTransaction({
          orderId: attempt.attempt_ref, amount: BigInt(order.amount_idr), expiryMinutes: minutes, finishUrl: finishUrl(order.id),
          customer: { name: actor.name || actor.email.split("@")[0], email: actor.email },
          item: { id: order.bundle_id, name: order.template_name_snapshot + " - " + order.bundle_name_snapshot },
        });
        return await transact(async db => {
          await db.query(
            `UPDATE public.payment_attempts SET status='OPEN', snap_token=$2, redirect_url=$3, updated_at=clock_timestamp()
             WHERE id=$1 AND status='CREATING'`, [attempt.id, snap.token, snap.redirectUrl],
          );
          return paymentView(db, order.id);
        });
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error;
        await transact(db => db.query(
          "UPDATE public.payment_attempts SET status=$2, updated_at=clock_timestamp() WHERE id=$1 AND status='CREATING'",
          [attempt.id, error.kind === "rejected" ? "FAILED" : "AMBIGUOUS"],
        ));
        log.error("snap request failed", { attemptRef: attempt.attempt_ref, kind: error.kind, status: error.status });
        throw unavailable();
      }
    }
    throw new UserError("PAYMENT_PENDING", "Status pembayaran sedang diperiksa. Coba lagi sebentar.");
  }

  return {
    applyStatus,
    reconcileAttempt,
    paymentView,
    startPayment,

    // "Ganti metode pembayaran": once a method is chosen in Snap, the transaction is bound to it. A pending transaction
    // is cancelled at Midtrans and a new Snap session (new attempt reference) is opened. The status API decides what
    // happened: paid in the meantime -> the paid order is returned and nothing is cancelled locally; still pending
    // (Midtrans refused to cancel) -> the customer is told to finish or wait; no method chosen yet -> the same session.
    async changeMethod(actor, orderId) {
      if (!gateway) throw unavailable();
      const current = await transact(async db => {
        const order = await lockOrder(db, orderId, actor.id);
        if (order.status === "PAID") return { done: await paymentView(db, order.id) };
        if (order.status !== "PENDING") throw new UserError("INVALID_STATE", "Pesanan ini sudah tidak dapat dibayar.");
        const { rows: [open] } = await db.query(
          "SELECT attempt_ref FROM public.payment_attempts WHERE order_id=$1 AND status = ANY($2) ORDER BY attempt_number DESC LIMIT 1",
          [order.id, openStates],
        );
        return { reference: open?.attempt_ref ?? null };
      });
      if (current.done) return current.done;
      if (current.reference) {
        const before = await lookup(current.reference);
        if (before && classifyTransaction(before) === "PENDING") {
          try {
            await gateway.cancel(current.reference);
          } catch (error) {
            if (!(error instanceof GatewayError)) throw error;
            if (error.kind === "rejected") throw unavailable();
          }
        }
        const { outcome } = await reconcileAttempt(current.reference, { abandonIfMissing: true });
        if (["PAID", "REPLAYED", "DUPLICATE_SETTLEMENT", "LATE_SETTLEMENT"].includes(outcome)) return transact(db => paymentView(db, orderId));
        if (outcome === "PENDING") {
          throw new UserError("PAYMENT_PENDING", "Metode pembayaran ini tidak dapat diganti. Selesaikan pembayarannya atau tunggu sampai kedaluwarsa.");
        }
      }
      return startPayment(actor, orderId);
    },

    // "Batalkan pesanan" by the customer, for an unpaid order. A transaction waiting for payment at Midtrans is cancelled
    // there first; the status API decides: paid in the meantime -> the order stays PAID (nothing is cancelled); still
    // payable (Midtrans refused) -> refused here too. Then the order, its open attempts and pending payment rows become
    // CANCELLED, which also frees the voucher quota and the pending-order slot. Repeating it is harmless.
    // A Snap session where no method was chosen yet has no transaction to cancel; a payment made with it afterwards is
    // recorded as LATE_SETTLEMENT for manual review, like a payment after expiry.
    async cancelOrder(actor, orderId) {
      const current = await transact(async db => {
        const order = await lockOrder(db, orderId, actor.id);
        if (order.status === "PAID") throw new UserError("INVALID_STATE", "Pesanan sudah dibayar dan tidak dapat dibatalkan.");
        if (order.status !== "PENDING") return { done: await paymentView(db, order.id) };
        const { rows } = await db.query(
          "SELECT attempt_ref FROM public.payment_attempts WHERE order_id=$1 AND status = ANY($2) ORDER BY attempt_number", [order.id, openStates],
        );
        return { references: rows.map(row => row.attempt_ref) };
      });
      if (current.done) return current.done;
      if (current.references.length && !gateway) throw unavailable();
      for (const reference of current.references) {
        const before = await lookup(reference);
        if (before && classifyTransaction(before) === "PENDING") {
          try {
            await gateway.cancel(reference);
          } catch (error) {
            if (!(error instanceof GatewayError)) throw error;
            if (error.kind === "rejected") throw unavailable();
          }
        }
        const { outcome } = await reconcileAttempt(reference, { abandonIfMissing: true });
        if (["PAID", "REPLAYED", "DUPLICATE_SETTLEMENT", "LATE_SETTLEMENT"].includes(outcome)) {
          throw new UserError("INVALID_STATE", "Pesanan sudah dibayar dan tidak dapat dibatalkan.");
        }
        if (outcome === "PENDING") {
          throw new UserError("PAYMENT_PENDING", "Pesanan tidak dapat dibatalkan karena pembayarannya sedang diproses. Selesaikan pembayaran atau tunggu sampai kedaluwarsa.");
        }
      }
      return transact(async db => {
        const order = await lockOrder(db, orderId, actor.id);
        if (order.status === "PAID") throw new UserError("INVALID_STATE", "Pesanan sudah dibayar dan tidak dapat dibatalkan.");
        if (order.status !== "PENDING") return paymentView(db, order.id);
        // A payment started in another tab meanwhile, with a method already chosen: leave it to finish or expire.
        const { rows: [busy] } = await db.query(
          "SELECT 1 FROM public.payment_attempts WHERE order_id=$1 AND status = ANY($2) AND gateway_status IS NOT NULL AND attempt_ref <> ALL($3)",
          [order.id, openStates, current.references],
        );
        if (busy) throw new UserError("PAYMENT_PENDING", "Pembayaran pesanan ini sedang berjalan. Coba lagi sebentar.");
        await db.query(
          "UPDATE public.payment_attempts SET status='CANCELLED', updated_at=clock_timestamp() WHERE order_id=$1 AND status = ANY($2)",
          [order.id, openStates],
        );
        await db.query("UPDATE public.payments SET status='CANCELLED', updated_at=clock_timestamp() WHERE order_id=$1 AND status='PENDING'", [order.id]);
        await db.query("UPDATE public.orders SET status='CANCELLED', updated_at=clock_timestamp() WHERE id=$1 AND status='PENDING'", [order.id]);
        return paymentView(db, order.id);
      });
    },

    // Browser "success" callbacks only trigger this refresh; entitlement still comes from the gateway status API.
    async refreshOrder(actor, orderId) {
      const { rows: attempts } = await transact(async db => {
        await lockOrder(db, orderId, actor.id);
        return db.query(
          "SELECT attempt_ref FROM public.payment_attempts WHERE order_id=$1 AND status = ANY($2) ORDER BY attempt_number", [orderId, openStates],
        );
      });
      for (const { attempt_ref } of attempts) await reconcileAttempt(attempt_ref);
      return transact(db => paymentView(db, orderId));
    },

    // Webhook: verify the signature, store the redacted event once, then re-read the transaction from the status API.
    async handleNotification(payload) {
      if (!gateway) return { status: 503 };
      const parsed = notification.safeParse(payload);
      if (!parsed.success || !validSignature(parsed.data, gateway.signatureKeys ?? gateway.serverKey)) return { status: 401 };
      const data = parsed.data;
      const eventKey = [data.transaction_id ?? "-", data.transaction_status, data.status_code, data.fraud_status ?? "-", data.gross_amount].join(":");
      const event = await transact(async db => {
        const { rows: [inserted] } = await db.query(
          `INSERT INTO public.payment_events (event_key, attempt_ref, gateway_status, payload_redacted)
           VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (gateway, event_key) DO NOTHING RETURNING id, processing_status`,
          [eventKey, data.order_id, data.transaction_status, JSON.stringify(redact(data))],
        );
        if (inserted) return inserted;
        const { rows: [existing] } = await db.query(
          "SELECT id, processing_status FROM public.payment_events WHERE gateway='MIDTRANS' AND event_key=$1", [eventKey],
        );
        return existing;
      });
      if (["PROCESSED", "IGNORED"].includes(event.processing_status)) return { status: 200, outcome: "REPLAYED" };

      const finish = (status, error) => transact(db => db.query(
        `UPDATE public.payment_events SET processing_status=$2, attempts=attempts+1, last_error=$3,
           order_id=coalesce(order_id,(SELECT a.order_id FROM public.payment_attempts a WHERE a.attempt_ref=payment_events.attempt_ref)),
           processed_at=CASE WHEN $2 IN ('PROCESSED','IGNORED') THEN clock_timestamp() END WHERE id=$1`,
        [event.id, status, error ?? null],
      ));
      let transaction;
      try {
        transaction = await gateway.status(data.order_id);
      } catch (error) {
        await finish("FAILED", error instanceof GatewayError ? "STATUS_UNAVAILABLE" : "STATUS_ERROR");
        return { status: 503 };
      }
      try {
        const result = await transact(db => applyStatus(db, data.order_id, transaction));
        // The notification claims payment but the status API does not confirm it (yet): keep the event open and let
        // Midtrans retry; scheduled reconciliation covers it too.
        if (classifyTransaction(data) === "PAID" && ["PENDING", "UNKNOWN", "MISSING"].includes(result.outcome)) {
          await finish("FAILED", "STATUS_NOT_CONFIRMED");
          return { status: 503 };
        }
        await finish(result.outcome === "UNKNOWN_ATTEMPT" ? "IGNORED" : "PROCESSED",
          ["AMOUNT_MISMATCH", "DUPLICATE_SETTLEMENT", "LATE_SETTLEMENT"].includes(result.outcome) ? result.outcome : null);
        return { status: 200, outcome: result.outcome };
      } catch (error) {
        log.error("payment notification failed", { attemptRef: data.order_id, code: error?.code });
        await finish("FAILED", "PROCESSING_ERROR");
        return { status: 500 };
      }
    },

    // Scheduled reconciliation (PRD §16): open or ambiguous attempts not checked recently, plus failed webhook events.
    async reconcileOpenAttempts({ olderThanMinutes = 10, batch = 50 } = {}) {
      const { rows } = await transact(db => db.query(
        `SELECT attempt_ref FROM public.payment_attempts WHERE status = ANY($1)
           AND coalesce(last_checked_at, created_at) < clock_timestamp() - make_interval(mins => $2)
         ORDER BY coalesce(last_checked_at, created_at) LIMIT $3`, [openStates, olderThanMinutes, batch],
      ));
      const outcomes = {};
      for (const { attempt_ref } of rows) {
        try {
          const { outcome } = await reconcileAttempt(attempt_ref, { abandonIfMissing: true });
          outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
        } catch {
          outcomes.ERROR = (outcomes.ERROR ?? 0) + 1;
        }
      }
      return { checked: rows.length, outcomes };
    },
  };
}
