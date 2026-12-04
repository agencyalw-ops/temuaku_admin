BEGIN;
SET LOCAL search_path = public;

-- Admin-managed vouchers (e.g. NATAL34 = 34% off) applied atomically when an order is created.
-- * PERCENT discount = floor(price x percent / 100), capped by max_discount_idr; FIXED discount = value.
--   The discount never exceeds the price and an order can never become free (the gateway cannot charge Rp0).
-- * Eligibility rules (all optional, empty = no restriction): bundleIds, templateIds, orderTypes.
-- * Quota counts redemptions whose order is PENDING, PAID or REFUNDED. Failed, expired or cancelled
--   checkouts release their slot automatically.

ALTER TABLE public.vouchers ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE public.vouchers
  ADD CONSTRAINT vouchers_description_check CHECK (char_length(description) <= 500),
  DROP CONSTRAINT vouchers_eligibility_check,
  ADD CONSTRAINT vouchers_eligibility_check CHECK (
    jsonb_typeof(eligibility) = 'object'
    AND eligibility - 'bundleIds' - 'templateIds' - 'orderTypes' = '{}'::jsonb
    AND coalesce(jsonb_typeof(eligibility -> 'bundleIds'), 'array') = 'array'
    AND coalesce(jsonb_typeof(eligibility -> 'templateIds'), 'array') = 'array'
    AND CASE WHEN NOT eligibility ? 'orderTypes' THEN true
             WHEN jsonb_typeof(eligibility -> 'orderTypes') <> 'array' THEN false
             ELSE jsonb_array_length(eligibility -> 'orderTypes') > 0
               AND (eligibility -> 'orderTypes') <@ '["PURCHASE", "EXTENSION"]'::jsonb END
  );

CREATE FUNCTION public.voucher_discount(kind public."DiscountType", amount bigint, cap bigint, price bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $fn$
  SELECT least(price, coalesce(cap, price),
    CASE WHEN kind = 'PERCENT' THEN floor(price::numeric * amount / 100)::bigint ELSE amount END);
$fn$;

CREATE FUNCTION public.voucher_applies(rules jsonb, kind public."OrderType", bundle uuid, template uuid) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $fn$
  SELECT (NOT rules ? 'orderTypes' OR (rules -> 'orderTypes') ? kind::text)
    AND (coalesce(jsonb_array_length(rules -> 'bundleIds'), 0) = 0 OR (rules -> 'bundleIds') ? bundle::text)
    AND (coalesce(jsonb_array_length(rules -> 'templateIds'), 0) = 0 OR (rules -> 'templateIds') ? template::text);
$fn$;

-- Validates a voucher code for one checkout under a row lock and returns the discount to snapshot.
CREATE FUNCTION public.quote_voucher(
  voucher_code text, customer uuid, kind public."OrderType", bundle uuid, template uuid, price bigint
) RETURNS TABLE (voucher_id uuid, discount bigint)
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  offer public.vouchers%ROWTYPE;
  total integer;
  mine integer;
  cut bigint;
BEGIN
  SELECT * INTO offer FROM public.vouchers WHERE code = upper(btrim(voucher_code)) FOR UPDATE;
  IF NOT FOUND OR offer.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Voucher code is not valid' USING ERRCODE = '23514';
  END IF;
  IF now() < offer.valid_from THEN RAISE EXCEPTION 'Voucher is not active yet' USING ERRCODE = '23514'; END IF;
  IF now() >= offer.valid_until THEN RAISE EXCEPTION 'Voucher has expired' USING ERRCODE = '23514'; END IF;
  IF NOT public.voucher_applies(offer.eligibility, kind, bundle, template) THEN
    RAISE EXCEPTION 'Voucher does not apply to this order' USING ERRCODE = '23514';
  END IF;
  IF price < offer.min_purchase_idr THEN
    RAISE EXCEPTION 'Voucher requires a minimum purchase of %', offer.min_purchase_idr USING ERRCODE = '23514';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE r.user_id = customer) INTO total, mine
    FROM public.voucher_redemptions r JOIN public.orders o ON o.id = r.order_id
    WHERE r.voucher_id = offer.id AND o.status IN ('PENDING', 'PAID', 'REFUNDED');
  IF offer.usage_limit IS NOT NULL AND total >= offer.usage_limit THEN
    RAISE EXCEPTION 'Voucher usage limit reached' USING ERRCODE = '23514';
  END IF;
  IF mine >= offer.per_user_limit THEN
    RAISE EXCEPTION 'Voucher already used by this customer' USING ERRCODE = '23514';
  END IF;
  cut := public.voucher_discount(offer.discount_type, offer.value, offer.max_discount_idr, price);
  IF cut >= price THEN RAISE EXCEPTION 'Voucher cannot make the order free' USING ERRCODE = '23514'; END IF;
  RETURN QUERY SELECT offer.id, cut;
END
$fn$;

-- The redemption must match its order, the voucher rules, and the live quota.
CREATE OR REPLACE FUNCTION public.guard_voucher_redemption() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  offer public.vouchers%ROWTYPE;
  target public.orders%ROWTYPE;
  template uuid;
  total integer;
  mine integer;
BEGIN
  SELECT * INTO offer FROM public.vouchers WHERE id = NEW.voucher_id FOR UPDATE;
  SELECT * INTO target FROM public.orders WHERE id = NEW.order_id;
  SELECT template_id INTO template FROM public.template_versions WHERE id = target.template_version_id;
  IF offer.status <> 'ACTIVE' OR NEW.created_at < offer.valid_from OR NEW.created_at >= offer.valid_until THEN
    RAISE EXCEPTION 'Voucher is not valid' USING ERRCODE = '23514';
  END IF;
  IF target.user_id IS DISTINCT FROM NEW.user_id OR target.discount_idr <> NEW.amount
     OR target.status NOT IN ('PENDING', 'PAID') OR target.price_snapshot < offer.min_purchase_idr
     OR NEW.amount <> public.voucher_discount(offer.discount_type, offer.value, offer.max_discount_idr, target.price_snapshot)
     OR NOT public.voucher_applies(offer.eligibility, target.order_type, target.bundle_id, template) THEN
    RAISE EXCEPTION 'Voucher redemption must match its order' USING ERRCODE = '23514';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE r.user_id = NEW.user_id) INTO total, mine
    FROM public.voucher_redemptions r JOIN public.orders o ON o.id = r.order_id
    WHERE r.voucher_id = NEW.voucher_id AND o.status IN ('PENDING', 'PAID', 'REFUNDED');
  IF (offer.usage_limit IS NOT NULL AND total >= offer.usage_limit) OR mine >= offer.per_user_limit THEN
    RAISE EXCEPTION 'Voucher usage limit reached' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

-- create_order gains an optional voucher code. Price, discount and redemption are written in one transaction.
DROP FUNCTION public.create_order(uuid, public."OrderType", text, uuid, uuid, uuid);
CREATE FUNCTION public.create_order(
  customer uuid, kind public."OrderType", reference text, sale_version uuid, offer uuid,
  invitation uuid DEFAULT NULL, voucher_code text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  item public.templates%ROWTYPE;
  package public.bundles%ROWTYPE;
  target public.invitations%ROWTYPE;
  original public.orders%ROWTYPE;
  offer_price bigint;
  duration integer;
  window_days integer;
  photos integer;
  music bigint;
  feature_set jsonb;
  applied uuid;
  cut bigint := 0;
  created uuid;
BEGIN
  PERFORM 1 FROM public.profiles WHERE id = customer AND status = 'ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'An active customer is required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO package FROM public.bundles WHERE id = offer AND is_active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bundle is not available' USING ERRCODE = '23514'; END IF;

  IF kind = 'PURCHASE' THEN
    IF invitation IS NOT NULL THEN RAISE EXCEPTION 'A purchase cannot target an invitation' USING ERRCODE = '23514'; END IF;
    SELECT t.* INTO item FROM public.templates t JOIN public.template_versions v ON v.template_id = t.id
      WHERE v.id = sale_version AND v.status = 'PUBLISHED' AND t.status = 'PUBLISHED' AND t.current_version_id = v.id FOR SHARE OF t;
    IF NOT FOUND THEN RAISE EXCEPTION 'Template version is not on sale' USING ERRCODE = '23514'; END IF;
    SELECT coalesce(tb.price_override, package.price) INTO offer_price FROM public.template_bundles tb
      WHERE tb.template_id = item.id AND tb.bundle_id = offer AND tb.is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'Bundle is not offered for this template' USING ERRCODE = '23514'; END IF;
    duration := package.duration_days;
    window_days := package.activation_window_days;
    photos := package.max_photos;
    music := package.max_music_size;
    feature_set := package.features;
  ELSE
    SELECT * INTO target FROM public.invitations WHERE id = invitation FOR SHARE;
    IF NOT FOUND OR target.user_id IS DISTINCT FROM customer OR target.template_version_id <> sale_version THEN
      RAISE EXCEPTION 'Extension must target the customer invitation' USING ERRCODE = '23514';
    END IF;
    IF target.first_published_at IS NULL OR target.status NOT IN ('ACTIVE', 'EXPIRED') OR target.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'Only published, non-trashed invitations can be extended' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO original FROM public.orders WHERE id = target.initial_order_id;
    IF original.bundle_id <> offer THEN
      RAISE EXCEPTION 'Extensions renew the original bundle' USING ERRCODE = '23514';
    END IF;
    SELECT t.* INTO item FROM public.templates t JOIN public.template_versions v ON v.template_id = t.id WHERE v.id = sale_version;
    IF item.status = 'REMOVED' THEN RAISE EXCEPTION 'Template was removed from the catalog' USING ERRCODE = '23514'; END IF;
    IF NOT package.extension_enabled OR package.extension_price IS NULL THEN
      RAISE EXCEPTION 'Bundle does not offer extensions' USING ERRCODE = '23514';
    END IF;
    offer_price := package.extension_price;
    duration := original.duration_snapshot;
    window_days := original.activation_window_snapshot;
    photos := original.max_photos_snapshot;
    music := original.max_music_size_snapshot;
    feature_set := original.features_snapshot;
  END IF;

  IF nullif(btrim(voucher_code), '') IS NOT NULL THEN
    SELECT q.voucher_id, q.discount INTO applied, cut
      FROM public.quote_voucher(voucher_code, customer, kind, offer, item.id, offer_price) q;
  END IF;

  INSERT INTO public.orders (merchant_order_ref, user_id, order_type, template_version_id, bundle_id, extends_invitation_id,
    price_snapshot, discount_idr, amount_idr, duration_snapshot, activation_window_snapshot, max_photos_snapshot,
    max_music_size_snapshot, features_snapshot, template_name_snapshot, bundle_name_snapshot)
  VALUES (reference, customer, kind, sale_version, offer, invitation, offer_price, cut, offer_price - cut,
    duration, window_days, photos, music, feature_set, item.name, package.name)
  RETURNING id INTO created;
  IF applied IS NOT NULL THEN
    INSERT INTO public.voucher_redemptions (voucher_id, user_id, order_id, amount) VALUES (applied, customer, created, cut);
  END IF;
  RETURN created;
END
$fn$;

DO $security$
DECLARE
  procedure_name regprocedure;
BEGIN
  FOR procedure_name IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('voucher_discount', 'voucher_applies', 'quote_voucher', 'create_order')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', procedure_name);
  END LOOP;
END
$security$;

COMMIT;
