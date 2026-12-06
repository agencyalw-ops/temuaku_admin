// Indonesian mobile numbers, stored as +628… (profiles_phone_check). Accepts 08…, 628… or +628…, with spaces, dots,
// dashes and brackets ignored. Same rule as the customer frontend (src/lib/validation.js there). null if not valid.
export function normalizePhone(value) {
  if (typeof value !== "string" || value.length > 32) return null;
  const compact = value.replace(/[\s.\-()]/g, "");
  if (!/^\+?\d+$/.test(compact)) return null;
  let national;
  if (compact.startsWith("+62")) national = compact.slice(3);
  else if (compact.startsWith("62")) national = compact.slice(2);
  else if (compact.startsWith("0")) national = compact.slice(1);
  else return null;
  if (national.startsWith("0")) national = national.slice(1);
  return /^8[1-9]\d{7,10}$/.test(national) ? `+62${national}` : null;
}
