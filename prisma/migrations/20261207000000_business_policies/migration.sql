BEGIN;
SET LOCAL search_path = public;

-- PRD 08 policy decisions (2026-12-04):
-- 1. Refund = 80% of the paid amount, rounded DOWN to a multiple of Rp1.000 (setting refund.rounding_unit: 100 or 1000).
-- 2. Refunds are unavailable after first publication and for extension orders (digital service already consumed).
-- 3. Longest retention window wins; refunded (revoked) invitations keep a dispute grace period before purge
--    (setting invitation.revoked_grace_days: 7-14, default 14).
-- 4. Unpublished invitations past their activation deadline expire via a daily job; an admin may reopen them
--    with a later deadline, a reason and an audit entry. The paid order stays PAID as financial history.
-- 5. An extension renews the original bundle with the original purchase duration.

ALTER TABLE public.invitations ADD COLUMN activation_expired_at timestamptz(6);
ALTER TABLE public.invitations DROP CONSTRAINT invitations_status_check;
ALTER TABLE public.invitations ADD CONSTRAINT invitations_status_check CHECK (
  (status <> 'ACTIVE' OR first_published_at IS NOT NULL)
  AND (status <> 'EXPIRED' OR first_published_at IS NOT NULL OR activation_expired_at IS NOT NULL)
  AND (activation_expired_at IS NULL OR first_published_at IS NULL)
  AND (status <> 'REVOKED' OR revoked_at IS NOT NULL)
  AND (status <> 'PURGED' OR (purged_at IS NOT NULL AND personalization = '{}' AND section_preferences = '{}'))
  AND (NOT is_published OR (status = 'ACTIVE' AND deleted_at IS NULL)));

-- Reads a numeric platform setting with a fallback and an allowed range.
CREATE FUNCTION public.platform_setting_integer(setting_key text, fallback integer, lowest integer, highest integer)
RETURNS integer
LANGUAGE plpgsql STABLE SET search_path = ''
AS $fn$
DECLARE
  raw jsonb;
  parsed numeric;
BEGIN
  SELECT value INTO raw FROM public.platform_settings WHERE key = setting_key;
  IF NOT FOUND THEN RETURN fallback; END IF;
  IF jsonb_typeof(raw) <> 'number' THEN
    RAISE EXCEPTION 'Setting % must be a number', setting_key USING ERRCODE = '22023';
  END IF;
  parsed := (raw #>> '{}')::numeric;
  IF parsed <> trunc(parsed) OR parsed < lowest OR parsed > highest THEN
    RAISE EXCEPTION 'Setting % must be an integer between % and %', setting_key, lowest, highest USING ERRCODE = '22023';
  END IF;
  RETURN parsed::integer;
END
$fn$;

CREATE FUNCTION public.refund_rounding_unit() RETURNS integer
LANGUAGE plpgsql STABLE SET search_path = ''
AS $fn$
DECLARE
  unit integer := public.platform_setting_integer('refund.rounding_unit', 1000, 100, 1000);
BEGIN
  IF unit NOT IN (100, 1000) THEN
    RAISE EXCEPTION 'Setting refund.rounding_unit must be 100 or 1000' USING ERRCODE = '22023';
  END IF;
  RETURN unit;
END
$fn$;

-- floor(amount * 0.8 / unit) * unit. Zero means the order is not refundable.
CREATE FUNCTION public.refund_eligible_amount(target_order uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SET search_path = ''
AS $fn$
DECLARE
  paid public.orders%ROWTYPE;
  unit integer := public.refund_rounding_unit();
BEGIN
  SELECT * INTO paid FROM public.orders WHERE id = target_order;
  IF NOT FOUND OR paid.order_type <> 'PURCHASE' OR paid.status <> 'PAID' THEN RETURN 0; END IF;
  PERFORM 1 FROM public.invitations WHERE initial_order_id = target_order AND first_published_at IS NOT NULL;
  IF FOUND THEN RETURN 0; END IF;
  RETURN (floor(paid.amount_idr::numeric * 4 / 5 / unit) * unit)::bigint;
END
$fn$;

-- Customer request: amount is always computed by the database, never supplied by the client.
CREATE FUNCTION public.request_refund(target_order uuid, customer uuid, note text) RETURNS uuid
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  paid public.orders%ROWTYPE;
  eligible bigint;
  created uuid;
BEGIN
  SELECT * INTO paid FROM public.orders WHERE id = target_order;
  IF NOT FOUND OR paid.user_id IS DISTINCT FROM customer THEN
    RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002';
  END IF;
  IF nullif(btrim(note), '') IS NULL THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '23514'; END IF;
  -- Same lock order as publish_invitation: the invitation row first.
  PERFORM 1 FROM public.invitations WHERE initial_order_id = target_order FOR UPDATE;
  eligible := public.refund_eligible_amount(target_order);
  IF eligible <= 0 THEN
    RAISE EXCEPTION 'Order is not eligible for a refund' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.refunds (order_id, requested_amount, reason, requested_by)
    VALUES (target_order, eligible, btrim(note), customer) RETURNING id INTO created;
  RETURN created;
END
$fn$;

CREATE OR REPLACE FUNCTION public.guard_refund() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  paid public.orders%ROWTYPE;
  published timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Refunds are financial history and cannot be deleted' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO paid FROM public.orders WHERE id = NEW.order_id;
  IF TG_OP = 'INSERT' THEN
    IF paid.status IS DISTINCT FROM 'PAID' OR NEW.status <> 'REQUESTED' THEN
      RAISE EXCEPTION 'Refunds start as requests on a paid order' USING ERRCODE = '23514';
    END IF;
    IF paid.order_type <> 'PURCHASE' THEN
      RAISE EXCEPTION 'Extension orders are non-refundable' USING ERRCODE = '23514';
    END IF;
    -- Serialises with publish_invitation, which takes the same row lock before checking open refunds.
    SELECT first_published_at INTO published FROM public.invitations WHERE initial_order_id = NEW.order_id FOR UPDATE;
    IF published IS NOT NULL THEN
      RAISE EXCEPTION 'Refunds are not available after the invitation is published' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF (NEW.order_id, NEW.requested_amount, NEW.reason, NEW.requested_by, NEW.created_at)
       IS DISTINCT FROM (OLD.order_id, OLD.requested_amount, OLD.reason, OLD.requested_by, OLD.created_at) THEN
      RAISE EXCEPTION 'Refund request data is immutable' USING ERRCODE = '23514';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
      (OLD.status = 'REQUESTED' AND NEW.status IN ('APPROVED', 'REJECTED'))
      OR (OLD.status = 'APPROVED' AND NEW.status = 'PROCESSING')
      OR (OLD.status = 'PROCESSING' AND NEW.status IN ('COMPLETED', 'FAILED'))
      OR (OLD.status = 'FAILED' AND NEW.status = 'PROCESSING')
    ) THEN
      RAISE EXCEPTION 'Invalid refund transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
    IF OLD.status IN ('COMPLETED', 'REJECTED') THEN
      RAISE EXCEPTION 'Closed refunds are immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.requested_amount::numeric * 5 > paid.amount_idr::numeric * 4 THEN
    RAISE EXCEPTION 'Refund cannot exceed 80 percent of the paid amount' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION public.review_refund(actor uuid, target_refund uuid, approve boolean, amount bigint, note text)
RETURNS public."RefundStatus"
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  request public.refunds%ROWTYPE;
  target public.invitations%ROWTYPE;
BEGIN
  PERFORM public.require_database_admin(actor);
  IF nullif(btrim(note), '') IS NULL THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '23514'; END IF;
  SELECT * INTO request FROM public.refunds WHERE id = target_refund;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund not found' USING ERRCODE = 'P0002'; END IF;
  SELECT i.* INTO target FROM public.invitations i WHERE i.initial_order_id = request.order_id FOR UPDATE;
  SELECT * INTO request FROM public.refunds WHERE id = target_refund FOR UPDATE;
  IF request.status <> 'REQUESTED' THEN RAISE EXCEPTION 'Refund was already reviewed' USING ERRCODE = '23514'; END IF;
  IF approve AND target.first_published_at IS NOT NULL THEN
    RAISE EXCEPTION 'Refunds are not available after the invitation is published' USING ERRCODE = '23514';
  END IF;
  UPDATE public.refunds SET status = CASE WHEN approve THEN 'APPROVED'::public."RefundStatus" ELSE 'REJECTED' END,
    approved_amount = CASE WHEN approve THEN amount END, reviewed_by = actor, reviewed_at = clock_timestamp(),
    review_reason = note, updated_at = clock_timestamp() WHERE id = target_refund;
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, previous_values, new_values, reason)
    VALUES (actor, CASE WHEN approve THEN 'APPROVE_REFUND' ELSE 'REJECT_REFUND' END, 'refund', target_refund::text,
      jsonb_build_object('status', request.status), jsonb_build_object('approvedAmount', CASE WHEN approve THEN amount END), note);
  RETURN CASE WHEN approve THEN 'APPROVED'::public."RefundStatus" ELSE 'REJECTED' END;
END
$fn$;

CREATE OR REPLACE FUNCTION public.complete_refund(target_refund uuid, reference text, at timestamptz DEFAULT clock_timestamp())
RETURNS boolean
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  request public.refunds%ROWTYPE;
  grace integer := public.platform_setting_integer('invitation.revoked_grace_days', 14, 7, 14);
BEGIN
  SELECT * INTO request FROM public.refunds WHERE id = target_refund;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM 1 FROM public.invitations WHERE initial_order_id = request.order_id FOR UPDATE;
  SELECT * INTO request FROM public.refunds WHERE id = target_refund FOR UPDATE;
  IF request.status = 'COMPLETED' THEN
    IF request.gateway_reference = reference THEN RETURN false; END IF;
    RAISE EXCEPTION 'Refund was completed with another reference' USING ERRCODE = '23505';
  END IF;
  IF request.status <> 'PROCESSING' THEN RAISE EXCEPTION 'Refund is not being processed' USING ERRCODE = '23514'; END IF;
  UPDATE public.refunds SET status = 'COMPLETED', gateway_reference = reference, processed_at = at, updated_at = clock_timestamp()
    WHERE id = target_refund;
  UPDATE public.orders SET status = 'REFUNDED', updated_at = clock_timestamp() WHERE id = request.order_id;
  UPDATE public.payments SET status = 'REFUNDED', updated_at = clock_timestamp() WHERE order_id = request.order_id AND status = 'VERIFIED';
  UPDATE public.invitations SET status = 'REVOKED', revoked_at = at, is_published = false,
    purge_at = greatest(coalesce(purge_at, '-infinity'), at + make_interval(days => grace)), updated_at = clock_timestamp()
    WHERE initial_order_id = request.order_id AND status IN ('DRAFT', 'EXPIRED') AND first_published_at IS NULL;
  RETURN true;
END
$fn$;

CREATE OR REPLACE FUNCTION public.guard_invitation() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  purchase public.orders%ROWTYPE;
  unpublished boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Invitations are purged, not deleted' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO purchase FROM public.orders WHERE id = NEW.initial_order_id;
    IF purchase.order_type IS DISTINCT FROM 'PURCHASE' OR purchase.status IS DISTINCT FROM 'PAID'
       OR purchase.template_version_id IS DISTINCT FROM NEW.template_version_id
       OR purchase.user_id IS DISTINCT FROM NEW.user_id THEN
      RAISE EXCEPTION 'An invitation requires its own paid purchase order' USING ERRCODE = '23514';
    END IF;
    IF NEW.status <> 'DRAFT' OR NEW.first_published_at IS NOT NULL OR NEW.is_published OR NEW.activation_expired_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new invitation starts as an unpublished draft' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  unpublished := OLD.first_published_at IS NULL;
  IF (NEW.initial_order_id, NEW.template_version_id, NEW.created_at)
     IS DISTINCT FROM (OLD.initial_order_id, OLD.template_version_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Invitation purchase data is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.activation_deadline <> OLD.activation_deadline AND (NEW.activation_deadline < OLD.activation_deadline OR NOT unpublished) THEN
    RAISE EXCEPTION 'Activation deadline can only move forward before the first publication' USING ERRCODE = '23514';
  END IF;
  IF NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation owner can only be detached' USING ERRCODE = '23514';
  END IF;
  IF OLD.first_published_at IS NOT NULL AND NEW.first_published_at IS DISTINCT FROM OLD.first_published_at THEN
    RAISE EXCEPTION 'First publication time is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.expired_at IS NOT NULL AND NEW.expired_at < OLD.expired_at THEN
    RAISE EXCEPTION 'Invitation expiry can only move forward' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'PURGED' THEN
    RAISE EXCEPTION 'Purged invitations are final' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'DRAFT' AND NEW.status IN ('ACTIVE', 'REVOKED', 'PURGED'))
    OR (OLD.status = 'DRAFT' AND NEW.status = 'EXPIRED' AND unpublished)
    OR (OLD.status = 'ACTIVE' AND NEW.status IN ('EXPIRED', 'REVOKED'))
    OR (OLD.status = 'EXPIRED' AND NEW.status = 'ACTIVE' AND NOT unpublished)
    OR (OLD.status = 'EXPIRED' AND NEW.status IN ('DRAFT', 'REVOKED') AND unpublished)
    OR (OLD.status = 'EXPIRED' AND NEW.status = 'PURGED')
    OR (OLD.status = 'REVOKED' AND NEW.status = 'PURGED')
  ) THEN
    RAISE EXCEPTION 'Invalid invitation transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION public.publish_invitation(target_invitation uuid, owner uuid, at timestamptz DEFAULT clock_timestamp())
RETURNS timestamptz
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  purchase public.orders%ROWTYPE;
BEGIN
  SELECT * INTO target FROM public.invitations WHERE id = target_invitation FOR UPDATE;
  IF NOT FOUND OR target.user_id IS DISTINCT FROM owner THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002';
  END IF;
  IF target.status NOT IN ('DRAFT', 'ACTIVE') OR target.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation cannot be published' USING ERRCODE = '23514';
  END IF;
  IF target.first_published_at IS NULL AND target.activation_deadline <= at THEN
    RAISE EXCEPTION 'Activation deadline has passed' USING ERRCODE = '23514';
  END IF;
  IF target.expired_at IS NOT NULL AND target.expired_at <= at THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.refunds WHERE order_id = target.initial_order_id AND status IN ('REQUESTED', 'APPROVED', 'PROCESSING');
  IF FOUND THEN RAISE EXCEPTION 'A refund is in progress for this invitation' USING ERRCODE = '23514'; END IF;
  IF target.first_published_at IS NULL THEN
    SELECT * INTO purchase FROM public.orders WHERE id = target.initial_order_id;
    UPDATE public.invitations SET first_published_at = at, expired_at = at + make_interval(days => purchase.duration_snapshot),
      status = 'ACTIVE', is_published = true, updated_at = clock_timestamp() WHERE id = target.id
      RETURNING expired_at INTO target.expired_at;
  ELSE
    UPDATE public.invitations SET is_published = true, updated_at = clock_timestamp() WHERE id = target.id;
  END IF;
  RETURN target.expired_at;
END
$fn$;

-- Daily job: unpublished drafts past their activation deadline expire. The order stays PAID.
CREATE FUNCTION public.expire_activation_deadlines(at timestamptz DEFAULT clock_timestamp()) RETURNS integer
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  changed integer;
BEGIN
  UPDATE public.invitations SET status = 'EXPIRED', activation_expired_at = at, is_published = false,
    purge_at = greatest(coalesce(purge_at, '-infinity'), at + interval '30 days'), updated_at = clock_timestamp()
    WHERE status = 'DRAFT' AND first_published_at IS NULL AND activation_deadline <= at;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END
$fn$;

-- Admin reopens an unpublished invitation with a later activation deadline (reason + audit).
CREATE FUNCTION public.extend_activation_deadline(
  actor uuid, target_invitation uuid, new_deadline timestamptz, note text, at timestamptz DEFAULT clock_timestamp()
) RETURNS timestamptz
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
BEGIN
  PERFORM public.require_database_admin(actor);
  IF nullif(btrim(note), '') IS NULL THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '23514'; END IF;
  SELECT * INTO target FROM public.invitations WHERE id = target_invitation FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002'; END IF;
  IF target.first_published_at IS NOT NULL OR NOT (target.status = 'DRAFT' OR (target.status = 'EXPIRED' AND target.activation_expired_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Only unpublished invitations can receive a new activation deadline' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.orders WHERE id = target.initial_order_id AND status = 'PAID';
  IF NOT FOUND THEN RAISE EXCEPTION 'The purchase is no longer paid' USING ERRCODE = '23514'; END IF;
  IF new_deadline <= at OR new_deadline <= target.activation_deadline THEN
    RAISE EXCEPTION 'The new deadline must be later than now and the current deadline' USING ERRCODE = '23514';
  END IF;
  UPDATE public.invitations SET activation_deadline = new_deadline, status = 'DRAFT', activation_expired_at = NULL,
    purge_at = CASE WHEN deleted_at IS NULL THEN NULL ELSE purge_at END, updated_at = clock_timestamp()
    WHERE id = target.id;
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, previous_values, new_values, reason)
    VALUES (actor, 'EXTEND_ACTIVATION_DEADLINE', 'invitation', target.id::text,
      jsonb_build_object('activationDeadline', target.activation_deadline, 'status', target.status),
      jsonb_build_object('activationDeadline', new_deadline, 'status', 'DRAFT'), note);
  RETURN new_deadline;
END
$fn$;

-- Longest retention wins: expired content 30 days, trash 30 days, refunded invitations a 7-14 day dispute grace.
CREATE OR REPLACE FUNCTION public.purge_invitation(target_invitation uuid, at timestamptz DEFAULT clock_timestamp()) RETURNS boolean
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  grace integer := public.platform_setting_integer('invitation.revoked_grace_days', 14, 7, 14);
  eligible timestamptz;
  item record;
BEGIN
  SELECT * INTO target FROM public.invitations WHERE id = target_invitation FOR UPDATE;
  IF NOT FOUND OR target.status = 'PURGED' THEN RETURN false; END IF;
  IF target.status = 'ACTIVE' OR (target.status = 'DRAFT' AND target.deleted_at IS NULL) THEN RETURN false; END IF;
  IF target.status = 'EXPIRED' AND target.expired_at > at THEN RETURN false; END IF;
  eligible := greatest(
    CASE WHEN target.status = 'EXPIRED'
      THEN coalesce(target.expired_at, target.activation_expired_at) + interval '30 days' ELSE '-infinity'::timestamptz END,
    CASE WHEN target.status = 'REVOKED'
      THEN target.revoked_at + make_interval(days => grace) ELSE '-infinity'::timestamptz END,
    coalesce(target.deleted_at + interval '30 days', '-infinity'::timestamptz));
  IF eligible > at THEN RETURN false; END IF;

  FOR item IN DELETE FROM public.invitation_media WHERE invitation_id = target.id RETURNING bucket, object_key LOOP
    INSERT INTO public.storage_jobs (job_type, bucket, object_key)
      VALUES ('DELETE_INVITATION_MEDIA', item.bucket, item.object_key)
      ON CONFLICT DO NOTHING;
  END LOOP;
  UPDATE public.invitations SET status = 'PURGED', is_published = false, personalization = '{}', section_preferences = '{}',
    purged_at = at, updated_at = clock_timestamp() WHERE id = target.id;
  RETURN true;
END
$fn$;

-- Extensions renew the original bundle for the original purchase duration and limits.
CREATE OR REPLACE FUNCTION public.create_order(
  customer uuid, kind public."OrderType", reference text, sale_version uuid, offer uuid, invitation uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  item public.templates%ROWTYPE;
  package public.bundles%ROWTYPE;
  target public.invitations%ROWTYPE;
  original public.orders%ROWTYPE;
  offer_price bigint;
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
    INSERT INTO public.orders (merchant_order_ref, user_id, order_type, template_version_id, bundle_id,
      price_snapshot, amount_idr, duration_snapshot, activation_window_snapshot, max_photos_snapshot, max_music_size_snapshot,
      features_snapshot, template_name_snapshot, bundle_name_snapshot)
    VALUES (reference, customer, kind, sale_version, offer, offer_price, offer_price, package.duration_days,
      package.activation_window_days, package.max_photos, package.max_music_size, package.features, item.name, package.name)
    RETURNING id INTO created;
    RETURN created;
  END IF;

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
  INSERT INTO public.orders (merchant_order_ref, user_id, order_type, template_version_id, bundle_id, extends_invitation_id,
    price_snapshot, amount_idr, duration_snapshot, activation_window_snapshot, max_photos_snapshot, max_music_size_snapshot,
    features_snapshot, template_name_snapshot, bundle_name_snapshot)
  VALUES (reference, customer, kind, sale_version, offer, invitation, package.extension_price, package.extension_price,
    original.duration_snapshot, original.activation_window_snapshot, original.max_photos_snapshot, original.max_music_size_snapshot,
    original.features_snapshot, item.name, package.name)
  RETURNING id INTO created;
  RETURN created;
END
$fn$;

DO $security$
DECLARE
  procedure_name regprocedure;
BEGIN
  FOR procedure_name IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'platform_setting_integer', 'refund_rounding_unit', 'refund_eligible_amount', 'request_refund',
      'expire_activation_deadlines', 'extend_activation_deadline'
    )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', procedure_name);
  END LOOP;
END
$security$;

COMMIT;
