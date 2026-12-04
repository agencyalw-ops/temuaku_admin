// Admin login throttling (PRD 02): per email and per client address, shared through PostgreSQL so the
// limit holds across server instances. A database outage falls back to this process' counters.
const windowSeconds = 15 * 60;
export const loginLimits = { email: 8, address: 30 };

export function clientAddress(request) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const address = forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
  return address.slice(0, 64).toLowerCase();
}

export function createLoginLimiter(db) {
  const local = new Map();

  function localHit(key, max) {
    const now = Date.now();
    for (const [candidate, entry] of local) if (entry.until <= now) local.delete(candidate);
    if (!local.has(key) && local.size >= 5000) return false;
    const entry = local.get(key) ?? { used: 0, until: now + windowSeconds * 1000 };
    entry.used++;
    local.set(key, entry);
    return entry.used <= max;
  }

  async function hit(key, max) {
    try {
      const { rows: [result] } = await db().query("SELECT public.admin_rate_hit($1,$2,$3) AS allowed", [key, max, windowSeconds]);
      return result.allowed;
    } catch {
      return localHit(key, max);
    }
  }

  return {
    async admit(email, address) {
      const byEmail = await hit("login:email:" + email.toLowerCase(), loginLimits.email);
      const byAddress = await hit("login:address:" + address, loginLimits.address);
      return byEmail && byAddress;
    },
    // A successful login clears the per-email counter so a legitimate admin is not locked out by earlier typos.
    async reset(email) {
      const key = "login:email:" + email.toLowerCase();
      local.delete(key);
      await db().query("DELETE FROM public.admin_rate_limits WHERE bucket=$1", [key]).catch(() => {});
    },
  };
}
