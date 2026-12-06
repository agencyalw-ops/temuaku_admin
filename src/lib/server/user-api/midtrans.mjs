// User Backend PRD §06: Midtrans Snap adapter (server-side only).
// - Snap:   POST {app}/snap/v1/transactions            (Basic auth: server key + ":")
// - Status: GET  {api}/v2/{order_id}/status
// - Cancel: POST {api}/v2/{order_id}/cancel           (a pending transaction, so the customer can pick another method)
// - Notification signature: SHA512(order_id + status_code + gross_amount + Signature Secret Key). Since 28 October 2026
//   Midtrans keeps this key apart from the Server Key (Dashboard > Settings > Access Keys). Accounts made before then
//   have the same value in both, so without MIDTRANS_SIGNATURE_SECRET_KEY the Server Key is used. During a rotation
//   MIDTRANS_SIGNATURE_SECRET_KEY_PREVIOUS is also accepted (Midtrans retries old notifications with the old key).
// Sandbox and production use different hosts and key prefixes; a key of the wrong environment is refused.
import { createHash, timingSafeEqual } from "node:crypto";

const hosts = {
  sandbox: { app: "https://app.sandbox.midtrans.com", api: "https://api.sandbox.midtrans.com" },
  production: { app: "https://app.midtrans.com", api: "https://api.midtrans.com" },
};

export class GatewayError extends Error {
  // kind: "rejected" (request definitely not accepted), "ambiguous" (outcome unknown: timeout, network, 5xx)
  constructor(kind, message, status) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

// Values pasted into a hosting dashboard often carry spaces, a newline or quotes around them.
const envValue = value => String(value ?? "").trim().replace(/^(["'])(.*)\1$/, "$2").trim();

export function midtransConfig(env) {
  const environment = envValue(env.MIDTRANS_ENV).toLowerCase() === "production" ? "production" : "sandbox";
  const serverKey = envValue(env.MIDTRANS_SERVER_KEY);
  if (!serverKey) return null;
  if (/^(SB-)?Mid-client-/.test(serverKey)) {
    throw new Error("MIDTRANS_SERVER_KEY berisi Client Key. Gunakan Server Key (Mid-server-… / SB-Mid-server-…).");
  }
  const sandboxKey = serverKey.startsWith("SB-Mid-server-");
  if ((environment === "sandbox") !== sandboxKey || !/^(SB-)?Mid-server-[^\s"\'`]+$/.test(serverKey)) {
    throw new Error("MIDTRANS_SERVER_KEY tidak cocok dengan MIDTRANS_ENV (" + environment + ").");
  }
  // Public key for Snap.js (payment popup on the customer site). Optional: without it the customer app redirects to Snap.
  const clientKey = envValue(env.MIDTRANS_CLIENT_KEY);
  const validClient = clientKey && /^(SB-)?Mid-client-[^\s"'`]+$/.test(clientKey) && clientKey.startsWith("SB-") === sandboxKey;
  const signatureKey = envValue(env.MIDTRANS_SIGNATURE_SECRET_KEY);
  const previousKey = envValue(env.MIDTRANS_SIGNATURE_SECRET_KEY_PREVIOUS);
  for (const key of [signatureKey, previousKey]) {
    if (key && (/\s/.test(key) || /^(SB-)?Mid-client-/.test(key))) throw new Error("MIDTRANS_SIGNATURE_SECRET_KEY tidak valid.");
  }
  const signatureKeys = [...new Set([signatureKey || serverKey, previousKey].filter(Boolean))];
  return {
    environment, serverKey, signatureKeys,
    ...(validClient && { clientKey }), ...(clientKey && !validClient && { clientKeyRejected: true }),
  };
}

// Snap.js for the popup, by environment. The customer app only loads one of these two URLs.
export const snapScripts = {
  sandbox: "https://app.sandbox.midtrans.com/snap/snap.js",
  production: "https://app.midtrans.com/snap/snap.js",
};

export function notificationSignature({ order_id, status_code, gross_amount }, key) {
  return createHash("sha512").update(String(order_id) + String(status_code) + String(gross_amount) + key).digest("hex");
}

// keys: one key or a list (current Signature Secret Key, then the previous one during a rotation). Every key is
// compared, so the time taken does not tell which one matched.
export function validSignature(payload, keys) {
  if (typeof payload?.signature_key !== "string" || !/^[0-9a-f]{128}$/i.test(payload.signature_key)) return false;
  const given = Buffer.from(payload.signature_key.toLowerCase(), "hex");
  let valid = false;
  for (const key of [keys].flat().filter(Boolean)) {
    if (timingSafeEqual(Buffer.from(notificationSignature(payload, key), "hex"), given)) valid = true;
  }
  return valid;
}

// "99000.00" -> 99000n. Anything that is not a whole rupiah amount is rejected (null).
export function grossAmount(value) {
  const match = /^(\d{1,15})(?:\.0{1,2})?$/.exec(String(value ?? ""));
  return match ? BigInt(match[1]) : null;
}

// Normalized outcome of a gateway transaction. Raw status stays separate (gateway_status columns).
export function classifyTransaction({ transaction_status: status, fraud_status: fraud }) {
  if (status === "settlement") return fraud === "deny" ? "FAILED" : "PAID";
  if (status === "capture") return fraud === "challenge" ? "PENDING" : fraud === "deny" ? "FAILED" : "PAID";
  if (status === "pending" || status === "authorize") return "PENDING";
  if (status === "deny" || status === "failure") return "FAILED";
  if (status === "cancel") return "CANCELLED";
  if (status === "expire") return "EXPIRED";
  if (["refund", "partial_refund", "chargeback", "partial_chargeback"].includes(status)) return "REVERSED";
  return "UNKNOWN";
}

export function createMidtrans({ environment, serverKey, signatureKeys = [serverKey], clientKey, fetch: send = globalThis.fetch, timeoutMs = 15_000 }) {
  const base = hosts[environment];
  const authorization = "Basic " + Buffer.from(serverKey + ":").toString("base64");
  const headers = { Accept: "application/json", "Content-Type": "application/json", Authorization: authorization };

  async function call(url, init) {
    let response;
    try {
      response = await send(url, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new GatewayError("ambiguous", "Gateway pembayaran tidak merespons.");
    }
    let body = null;
    try { body = await response.json(); } catch { body = null; }
    return { status: response.status, body };
  }

  return {
    environment,
    serverKey,
    signatureKeys,
    clientKey,
    // Creates a Snap session. A 4xx answer means Midtrans did not create it; timeouts/5xx are ambiguous.
    async createTransaction({ orderId, amount, customer, item, expiryMinutes, finishUrl }) {
      const gross = Number(amount);
      const payload = {
        transaction_details: { order_id: orderId, gross_amount: gross },
        item_details: [{ id: item.id.slice(0, 50), price: gross, quantity: 1, name: item.name.slice(0, 50) }],
        customer_details: { first_name: customer.name.slice(0, 255), email: customer.email },
        expiry: { unit: "minute", duration: expiryMinutes },
        ...(finishUrl && { callbacks: { finish: finishUrl } }),
      };
      const { status, body } = await call(base.app + "/snap/v1/transactions", { method: "POST", body: JSON.stringify(payload) });
      if (status >= 200 && status < 300 && typeof body?.token === "string" && typeof body?.redirect_url === "string"
          && body.redirect_url.startsWith("https://")) {
        return { token: body.token, redirectUrl: body.redirect_url };
      }
      if (status >= 400 && status < 500 && status !== 408) throw new GatewayError("rejected", "Gateway menolak transaksi.", status);
      throw new GatewayError("ambiguous", "Gateway pembayaran tidak merespons.", status);
    },
    // Authoritative transaction state. Returns null when Midtrans has no transaction for this order id (yet).
    async status(orderId) {
      const { status, body } = await call(base.api + "/v2/" + encodeURIComponent(orderId) + "/status", { method: "GET" });
      if (status === 404 || body?.status_code === "404") return null;
      if (status >= 200 && status < 300 && body && body.order_id === orderId && typeof body.transaction_status === "string") {
        if (body.signature_key && !validSignature(body, signatureKeys)) throw new GatewayError("ambiguous", "Signature status tidak valid.");
        return body;
      }
      if (status === 401 || status === 403) throw new GatewayError("rejected", "Kredensial gateway ditolak.", status);
      throw new GatewayError("ambiguous", "Status gateway tidak tersedia.", status);
    },
    // Asks Midtrans to cancel a pending transaction. The answer is only a hint: callers re-read the status API, which
    // decides (a transaction paid in the meantime cannot be cancelled and stays paid).
    async cancel(orderId) {
      const { status, body } = await call(base.api + "/v2/" + encodeURIComponent(orderId) + "/cancel", { method: "POST" });
      if (status === 401 || status === 403) throw new GatewayError("rejected", "Kredensial gateway ditolak.", status);
      if (status >= 500 || status === 408) throw new GatewayError("ambiguous", "Gateway pembayaran tidak merespons.", status);
      return { statusCode: String(body?.status_code ?? status), transactionStatus: body?.transaction_status ?? null };
    },
  };
}
