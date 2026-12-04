import { ApiError } from "./http.mjs";
import { audit, expectRow, pageQuery } from "./db.mjs";

// Redemptions on failed, expired or cancelled orders do not consume quota (same rule as quote_voucher).
const usage = `(SELECT count(*)::integer FROM public.voucher_redemptions r JOIN public.orders o ON o.id=r.order_id
  WHERE r.voucher_id=x.id AND o.status IN ('PENDING','PAID','REFUNDED'))`;
const state = `CASE WHEN x.status='INACTIVE' THEN 'INACTIVE' WHEN clock_timestamp()<x.valid_from THEN 'SCHEDULED'
  WHEN clock_timestamp()>=x.valid_until THEN 'EXPIRED' WHEN x.usage_limit IS NOT NULL AND ${usage}>=x.usage_limit THEN 'EXHAUSTED'
  ELSE 'ACTIVE' END`;
const columns = `x.*,${usage} AS used,${state} AS state`;

const fields = {
  code:"code",description:"description",discountType:"discount_type",value:"value",maxDiscount:"max_discount_idr",
  minPurchase:"min_purchase_idr",validFrom:"valid_from",validUntil:"valid_until",usageLimit:"usage_limit",
  perUserLimit:"per_user_limit",eligibility:"eligibility",isActive:"status",
};

const text = value => value === null || value === undefined ? null : String(value);

export function voucherView(row) {
  return {
    id:row.id, code:row.code, description:row.description, discountType:row.discount_type, value:text(row.value),
    maxDiscount:text(row.max_discount_idr), minPurchase:text(row.min_purchase_idr), validFrom:row.valid_from, validUntil:row.valid_until,
    usageLimit:row.usage_limit, perUserLimit:row.per_user_limit, eligibility:row.eligibility, isActive:row.status==="ACTIVE",
    used:row.used ?? 0, state:row.state, createdAt:row.created_at, updatedAt:row.updated_at,
  };
}

function columnValue(key, value) {
  if (key === "isActive") return value ? "ACTIVE" : "INACTIVE";
  if (key === "eligibility") return JSON.stringify(value);
  return value;
}

// Cross-field rules are checked on the merged record so PATCH gets the same messages as POST.
function check(record) {
  const problems = {};
  const value = BigInt(record.value);
  if (value <= 0n) problems.value = "Nilai diskon harus lebih dari 0.";
  if (record.discountType === "PERCENT" && value > 100n) problems.value = "Persentase tidak boleh lebih dari 100%.";
  if (record.maxDiscount !== null && BigInt(record.maxDiscount) <= 0n) problems.maxDiscount = "Potongan maksimal harus lebih dari 0.";
  if (new Date(record.validUntil).getTime() <= new Date(record.validFrom).getTime()) problems.validUntil = "Waktu berakhir harus setelah waktu mulai.";
  if (record.usageLimit !== null && record.perUserLimit > record.usageLimit) problems.perUserLimit = "Batas per pelanggan tidak boleh melebihi kuota.";
  if (Object.keys(problems).length) throw new ApiError(422, "INVALID_VOUCHER", "Ketentuan voucher tidak valid.", problems);
}

async function checkTargets(db, eligibility = {}) {
  for (const [key, table, label] of [["bundleIds","public.bundles","Paket"],["templateIds","public.templates","Template"]]) {
    const ids = eligibility[key] ?? [];
    if (new Set(ids).size !== ids.length) throw new ApiError(422, "INVALID_VOUCHER", label+" ganda dalam ketentuan voucher.", {["eligibility."+key]:"Hapus pilihan ganda."});
    if (!ids.length) continue;
    const { rows: [found] } = await db.query(`SELECT count(*)::integer AS n FROM ${table} WHERE id=ANY($1::uuid[])`, [ids]);
    if (found.n !== ids.length) throw new ApiError(422, "INVALID_VOUCHER", label+" pada ketentuan voucher tidak ditemukan.", {["eligibility."+key]:"Pilih data yang tersedia."});
  }
}

async function reload(db, id) {
  const { rows: [row] } = await db.query(`SELECT ${columns} FROM public.vouchers x WHERE x.id=$1`, [id]);
  return voucherView(row);
}

async function codeTaken(db, code, id = null) {
  const { rows } = await db.query("SELECT 1 FROM public.vouchers WHERE code=$1 AND id IS DISTINCT FROM $2", [code, id]);
  if (rows.length) throw new ApiError(409, "VOUCHER_CODE_TAKEN", "Kode voucher sudah dipakai.", {code:"Gunakan kode lain."});
}

export function createVoucherApi({ secured }) {
  return {
    listVouchers: (actor, query) => secured(actor, db => pageQuery(db, query, {
      table:"public.vouchers", columns, translate:voucherView, name:"x.code",
      search:"concat_ws(' ',x.code,x.description)", filters:[[state, query.state]],
    })),

    voucherDetail: (actor, id) => secured(actor, async db => {
      await expectRow(db, "public.vouchers", id);
      const { rows } = await db.query(
        `SELECT r.id,r.order_id,r.user_id,r.amount::text,r.created_at,o.merchant_order_ref,o.status AS order_status,
           o.order_type,o.price_snapshot::text AS price,o.amount_idr::text AS paid_amount,p.email
         FROM public.voucher_redemptions r JOIN public.orders o ON o.id=r.order_id LEFT JOIN public.profiles p ON p.id=r.user_id
         WHERE r.voucher_id=$1 ORDER BY r.created_at DESC,r.id LIMIT 50`, [id],
      );
      return {
        ...await reload(db, id),
        redemptions: rows.map(row => ({
          id:row.id, orderId:row.order_id, orderRef:row.merchant_order_ref, orderStatus:row.order_status, orderType:row.order_type,
          customerId:row.user_id, customerEmail:row.email, price:row.price, discount:row.amount, paidAmount:row.paid_amount, createdAt:row.created_at,
        })),
      };
    }),

    createVoucher: (actor, input) => secured(actor, async db => {
      check(input);
      await checkTargets(db, input.eligibility);
      await codeTaken(db, input.code);
      const keys = Object.keys(fields);
      const { rows: [row] } = await db.query(
        `INSERT INTO public.vouchers (${keys.map(key => fields[key]).join(",")})
         VALUES (${keys.map((key, index) => "$"+(index+1)+(key==="eligibility"?"::jsonb":"")).join(",")}) RETURNING id`,
        keys.map(key => columnValue(key, input[key])),
      );
      const created = await reload(db, row.id);
      await audit(db, actor, "CREATE_VOUCHER", "voucher", row.id, {after:created});
      return created;
    }),

    updateVoucher: (actor, id, input) => secured(actor, async db => {
      await expectRow(db, "public.vouchers", id);
      const before = await reload(db, id);
      if (input.code !== undefined && input.code !== before.code) {
        const { rows } = await db.query("SELECT 1 FROM public.voucher_redemptions WHERE voucher_id=$1 LIMIT 1", [id]);
        if (rows.length) throw new ApiError(409, "VOUCHER_REDEEMED", "Kode voucher yang sudah dipakai tidak dapat diganti. Buat voucher baru.", {code:"Kode terkunci."});
        await codeTaken(db, input.code, id);
      }
      check({ ...before, ...input });
      if (input.eligibility) await checkTargets(db, input.eligibility);
      const keys = Object.keys(input);
      await db.query(
        `UPDATE public.vouchers SET ${keys.map((key, index) => fields[key]+"=$"+(index+2)+(key==="eligibility"?"::jsonb":"")).join(",")},
         updated_at=clock_timestamp() WHERE id=$1`,
        [id, ...keys.map(key => columnValue(key, input[key]))],
      );
      const after = await reload(db, id);
      await audit(db, actor, "UPDATE_VOUCHER", "voucher", id, {before, after});
      return after;
    }),

    deleteVoucher: (actor, id, { reason }) => secured(actor, async db => {
      await expectRow(db, "public.vouchers", id);
      const before = await reload(db, id);
      const { rows } = await db.query("SELECT 1 FROM public.voucher_redemptions WHERE voucher_id=$1 LIMIT 1", [id]);
      if (rows.length) throw new ApiError(409, "VOUCHER_REDEEMED", "Voucher sudah pernah dipakai. Nonaktifkan voucher agar riwayat penukaran tetap terjaga.");
      await db.query("DELETE FROM public.vouchers WHERE id=$1", [id]);
      await audit(db, actor, "DELETE_VOUCHER", "voucher", id, {before, reason});
    }),
  };
}
