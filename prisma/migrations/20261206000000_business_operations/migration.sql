BEGIN;
SET LOCAL search_path = public;

-- PRD 08 (future phase): relations and invariants for orders, payments, invitations, refunds and vouchers.
-- No payment gateway calls live here. Policies marked TBD in the PRD are intentionally not decided:
-- activation-deadline outcome, refund rounding, post-publish refunds, and trash/expiry retention precedence.

CREATE TYPE "OrderType" AS ENUM ('PURCHASE', 'EXTENSION');
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'PAID', 'FAILED', 'EXPIRED', 'CANCELLED', 'REFUNDED');
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'VERIFIED', 'FAILED', 'EXPIRED', 'CANCELLED', 'REFUNDED');
CREATE TYPE "InvitationStatus" AS ENUM ('DRAFT', 'ACTIVE', 'EXPIRED', 'REVOKED', 'PURGED');
CREATE TYPE "MediaType" AS ENUM ('PHOTO', 'MUSIC');
CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'PROCESSING', 'COMPLETED', 'FAILED');
CREATE TYPE "DiscountType" AS ENUM ('PERCENT', 'FIXED');
CREATE TYPE "VoucherStatus" AS ENUM ('ACTIVE', 'INACTIVE');

CREATE TABLE "orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_order_ref" TEXT NOT NULL,
    "user_id" UUID,
    "order_type" "OrderType" NOT NULL,
    "template_version_id" UUID NOT NULL,
    "bundle_id" UUID NOT NULL,
    "extends_invitation_id" UUID,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "price_snapshot" BIGINT NOT NULL,
    "discount_idr" BIGINT NOT NULL DEFAULT 0,
    "amount_idr" BIGINT NOT NULL,
    "duration_snapshot" INTEGER NOT NULL,
    "activation_window_snapshot" INTEGER NOT NULL,
    "max_photos_snapshot" INTEGER NOT NULL,
    "max_music_size_snapshot" BIGINT NOT NULL,
    "features_snapshot" JSONB NOT NULL DEFAULT '{}',
    "template_name_snapshot" TEXT NOT NULL,
    "bundle_name_snapshot" TEXT NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "order_id" UUID NOT NULL,
    "gateway" TEXT NOT NULL DEFAULT 'MIDTRANS',
    "gateway_transaction_id" TEXT,
    "method" TEXT,
    "gateway_status" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "amount_idr" BIGINT NOT NULL,
    "verified_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "initial_order_id" UUID NOT NULL,
    "template_version_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "personalization" JSONB NOT NULL DEFAULT '{}',
    "section_preferences" JSONB NOT NULL DEFAULT '{}',
    "status" "InvitationStatus" NOT NULL DEFAULT 'DRAFT',
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "activation_deadline" TIMESTAMPTZ(6) NOT NULL,
    "first_published_at" TIMESTAMPTZ(6),
    "expired_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    "purge_at" TIMESTAMPTZ(6),
    "purged_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "invitation_extensions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "invitation_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "previous_expired_at" TIMESTAMPTZ(6) NOT NULL,
    "new_expired_at" TIMESTAMPTZ(6) NOT NULL,
    "applied_by" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitation_extensions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "invitation_media" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "invitation_id" UUID NOT NULL,
    "bucket" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "media_type" "MediaType" NOT NULL,
    "section_key" TEXT,
    "mime_type" TEXT NOT NULL,
    "file_size" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitation_media_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "refunds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "order_id" UUID NOT NULL,
    "requested_amount" BIGINT NOT NULL,
    "approved_amount" BIGINT,
    "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT NOT NULL,
    "requested_by" UUID,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "review_reason" TEXT,
    "processed_at" TIMESTAMPTZ(6),
    "gateway_reference" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vouchers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "discount_type" "DiscountType" NOT NULL,
    "value" BIGINT NOT NULL,
    "max_discount_idr" BIGINT,
    "min_purchase_idr" BIGINT NOT NULL DEFAULT 0,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_until" TIMESTAMPTZ(6) NOT NULL,
    "usage_limit" INTEGER,
    "per_user_limit" INTEGER NOT NULL DEFAULT 1,
    "eligibility" JSONB NOT NULL DEFAULT '{}',
    "status" "VoucherStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vouchers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "voucher_redemptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "voucher_id" UUID NOT NULL,
    "user_id" UUID,
    "order_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voucher_redemptions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "platform_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("key")
);

-- Indexes
CREATE UNIQUE INDEX "orders_merchant_order_ref_key" ON "orders"("merchant_order_ref");
CREATE INDEX "orders_user_id_created_at_idx" ON "orders"("user_id", "created_at");
CREATE INDEX "orders_status_created_at_idx" ON "orders"("status", "created_at");
CREATE INDEX "orders_template_version_id_idx" ON "orders"("template_version_id");
CREATE INDEX "orders_bundle_id_idx" ON "orders"("bundle_id");
CREATE INDEX "orders_extends_invitation_id_idx" ON "orders"("extends_invitation_id");
CREATE UNIQUE INDEX "payments_gateway_transaction_key" ON "payments"("gateway", "gateway_transaction_id");
CREATE INDEX "payments_order_id_idx" ON "payments"("order_id");
CREATE UNIQUE INDEX "payments_one_verified_per_order" ON "payments"("order_id") WHERE "status" = 'VERIFIED';
CREATE UNIQUE INDEX "invitations_initial_order_id_key" ON "invitations"("initial_order_id");
CREATE UNIQUE INDEX "invitations_slug_key" ON "invitations"("slug");
CREATE INDEX "invitations_user_id_idx" ON "invitations"("user_id");
CREATE INDEX "invitations_status_expired_at_idx" ON "invitations"("status", "expired_at");
CREATE INDEX "invitations_purge_at_idx" ON "invitations"("purge_at");
CREATE INDEX "invitations_template_version_id_idx" ON "invitations"("template_version_id");
CREATE UNIQUE INDEX "invitation_extensions_order_id_key" ON "invitation_extensions"("order_id");
CREATE INDEX "invitation_extensions_invitation_id_idx" ON "invitation_extensions"("invitation_id");
CREATE UNIQUE INDEX "invitation_media_bucket_object_key_key" ON "invitation_media"("bucket", "object_key");
CREATE INDEX "invitation_media_invitation_id_idx" ON "invitation_media"("invitation_id");
CREATE INDEX "refunds_order_id_idx" ON "refunds"("order_id");
CREATE UNIQUE INDEX "refunds_gateway_reference_key" ON "refunds"("gateway_reference");
CREATE UNIQUE INDEX "refunds_one_open_per_order" ON "refunds"("order_id") WHERE "status" NOT IN ('REJECTED', 'FAILED');
CREATE UNIQUE INDEX "vouchers_code_key" ON "vouchers"("code");
CREATE UNIQUE INDEX "voucher_redemptions_order_id_key" ON "voucher_redemptions"("order_id");
CREATE INDEX "voucher_redemptions_voucher_id_user_id_idx" ON "voucher_redemptions"("voucher_id", "user_id");

-- Foreign keys: financial history is never cascaded away. Personal identities may be detached (SET NULL).
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "template_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_bundle_id_fkey" FOREIGN KEY ("bundle_id") REFERENCES "bundles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_extends_invitation_id_fkey" FOREIGN KEY ("extends_invitation_id") REFERENCES "invitations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_initial_order_id_fkey" FOREIGN KEY ("initial_order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "template_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invitation_extensions" ADD CONSTRAINT "invitation_extensions_invitation_id_fkey" FOREIGN KEY ("invitation_id") REFERENCES "invitations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invitation_extensions" ADD CONSTRAINT "invitation_extensions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invitation_extensions" ADD CONSTRAINT "invitation_extensions_applied_by_fkey" FOREIGN KEY ("applied_by") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invitation_media" ADD CONSTRAINT "invitation_media_invitation_id_fkey" FOREIGN KEY ("invitation_id") REFERENCES "invitations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "vouchers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Row checks
ALTER TABLE public.orders
  ADD CONSTRAINT orders_merchant_order_ref_check CHECK (merchant_order_ref ~ '^[A-Za-z0-9_-]{1,50}$'),
  ADD CONSTRAINT orders_amount_check CHECK (price_snapshot >= 0 AND discount_idr >= 0 AND discount_idr <= price_snapshot
    AND amount_idr = price_snapshot - discount_idr),
  ADD CONSTRAINT orders_snapshot_check CHECK (duration_snapshot > 0 AND activation_window_snapshot >= 0
    AND max_photos_snapshot >= 0 AND max_music_size_snapshot >= 0 AND jsonb_typeof(features_snapshot) = 'object'),
  ADD CONSTRAINT orders_type_relation_check CHECK ((order_type = 'EXTENSION') = (extends_invitation_id IS NOT NULL)),
  ADD CONSTRAINT orders_paid_at_check CHECK (status NOT IN ('PAID', 'REFUNDED') OR paid_at IS NOT NULL);
ALTER TABLE public.payments
  ADD CONSTRAINT payments_amount_check CHECK (amount_idr >= 0),
  ADD CONSTRAINT payments_verified_check CHECK (status <> 'VERIFIED'
    OR (verified_at IS NOT NULL AND gateway_transaction_id IS NOT NULL));
ALTER TABLE public.invitations
  ADD CONSTRAINT invitations_slug_check CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND char_length(slug) <= 80),
  ADD CONSTRAINT invitations_json_check CHECK (jsonb_typeof(personalization) = 'object' AND jsonb_typeof(section_preferences) = 'object'),
  ADD CONSTRAINT invitations_clock_check CHECK ((first_published_at IS NULL) = (expired_at IS NULL)
    AND (expired_at IS NULL OR expired_at > first_published_at)),
  ADD CONSTRAINT invitations_status_check CHECK (
    (status <> 'ACTIVE' OR first_published_at IS NOT NULL)
    AND (status <> 'EXPIRED' OR first_published_at IS NOT NULL)
    AND (status <> 'REVOKED' OR revoked_at IS NOT NULL)
    AND (status <> 'PURGED' OR (purged_at IS NOT NULL AND personalization = '{}' AND section_preferences = '{}'))
    AND (NOT is_published OR (status = 'ACTIVE' AND deleted_at IS NULL)));
ALTER TABLE public.invitation_extensions
  ADD CONSTRAINT invitation_extensions_clock_check CHECK (new_expired_at > previous_expired_at),
  ADD CONSTRAINT invitation_extensions_manual_check CHECK (applied_by IS NULL OR nullif(btrim(reason), '') IS NOT NULL);
ALTER TABLE public.invitation_media
  ADD CONSTRAINT invitation_media_bucket_check CHECK (bucket = 'invitation-media'),
  ADD CONSTRAINT invitation_media_size_check CHECK (file_size > 0);
ALTER TABLE public.refunds
  ADD CONSTRAINT refunds_amount_check CHECK (requested_amount > 0
    AND (approved_amount IS NULL OR (approved_amount > 0 AND approved_amount <= requested_amount))),
  ADD CONSTRAINT refunds_reason_check CHECK (nullif(btrim(reason), '') IS NOT NULL),
  ADD CONSTRAINT refunds_review_check CHECK (
    (status NOT IN ('APPROVED', 'PROCESSING', 'COMPLETED') OR (approved_amount IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
    AND (status <> 'REJECTED' OR (reviewed_by IS NOT NULL AND nullif(btrim(review_reason), '') IS NOT NULL))
    AND (status <> 'COMPLETED' OR (processed_at IS NOT NULL AND gateway_reference IS NOT NULL)));
ALTER TABLE public.vouchers
  ADD CONSTRAINT vouchers_code_check CHECK (code ~ '^[A-Z0-9_-]{3,40}$'),
  ADD CONSTRAINT vouchers_value_check CHECK (value > 0 AND (discount_type <> 'PERCENT' OR value <= 100)
    AND (max_discount_idr IS NULL OR max_discount_idr > 0) AND min_purchase_idr >= 0),
  ADD CONSTRAINT vouchers_window_check CHECK (valid_until > valid_from),
  ADD CONSTRAINT vouchers_limit_check CHECK ((usage_limit IS NULL OR usage_limit > 0) AND per_user_limit > 0),
  ADD CONSTRAINT vouchers_eligibility_check CHECK (jsonb_typeof(eligibility) = 'object');
ALTER TABLE public.voucher_redemptions
  ADD CONSTRAINT voucher_redemptions_amount_check CHECK (amount > 0);
ALTER TABLE public.platform_settings
  ADD CONSTRAINT platform_settings_key_check CHECK (key ~ '^[a-z][a-z0-9_.]{1,79}$'
    AND key !~* '(secret|password|passwd|token|credential|private|server_?key|api_?key|signature)');

-- Order snapshots are immutable; only payment state and identity detachment may change.
CREATE FUNCTION public.guard_order() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Orders are financial history and cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new order must be pending' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'paid_at' - 'updated_at' - 'user_id')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'paid_at' - 'updated_at' - 'user_id') THEN
    RAISE EXCEPTION 'Order snapshots are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'Order owner can only be detached' USING ERRCODE = '23514';
  END IF;
  IF OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN
    RAISE EXCEPTION 'Payment time is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'PENDING' AND NEW.status IN ('PAID', 'FAILED', 'EXPIRED', 'CANCELLED'))
    OR (OLD.status = 'PAID' AND NEW.status = 'REFUNDED')
  ) THEN
    RAISE EXCEPTION 'Invalid order transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER guard_order BEFORE INSERT OR UPDATE OR DELETE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_order();

CREATE FUNCTION public.guard_payment() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Payments are financial history and cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.order_id, NEW.gateway, NEW.amount_idr) IS DISTINCT FROM (OLD.order_id, OLD.gateway, OLD.amount_idr) THEN
    RAISE EXCEPTION 'Payment identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.gateway_transaction_id IS NOT NULL
     AND NEW.gateway_transaction_id IS DISTINCT FROM OLD.gateway_transaction_id THEN
    RAISE EXCEPTION 'Gateway reference is immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('VERIFIED', 'REFUNDED') AND NEW.status <> OLD.status
     AND NOT (OLD.status = 'VERIFIED' AND NEW.status = 'REFUNDED') THEN
    RAISE EXCEPTION 'Verified payments cannot move back' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'VERIFIED' AND NOT EXISTS (
    SELECT 1 FROM public.orders WHERE id = NEW.order_id AND amount_idr = NEW.amount_idr
  ) THEN
    RAISE EXCEPTION 'Verified amount must equal the order amount' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER guard_payment BEFORE INSERT OR UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.guard_payment();

-- Invitations: one initial purchase = one invitation, immutable activation clock, monotonic expiry.
CREATE FUNCTION public.guard_invitation() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  purchase public.orders%ROWTYPE;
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
    IF NEW.status <> 'DRAFT' OR NEW.first_published_at IS NOT NULL OR NEW.is_published THEN
      RAISE EXCEPTION 'A new invitation starts as an unpublished draft' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.initial_order_id, NEW.template_version_id, NEW.activation_deadline, NEW.created_at)
     IS DISTINCT FROM (OLD.initial_order_id, OLD.template_version_id, OLD.activation_deadline, OLD.created_at) THEN
    RAISE EXCEPTION 'Invitation purchase data is immutable' USING ERRCODE = '23514';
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
    OR (OLD.status = 'ACTIVE' AND NEW.status IN ('EXPIRED', 'REVOKED'))
    OR (OLD.status = 'EXPIRED' AND NEW.status IN ('ACTIVE', 'PURGED'))
    OR (OLD.status = 'REVOKED' AND NEW.status = 'PURGED')
  ) THEN
    RAISE EXCEPTION 'Invalid invitation transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER guard_invitation BEFORE INSERT OR UPDATE OR DELETE ON public.invitations
  FOR EACH ROW EXECUTE FUNCTION public.guard_invitation();

CREATE FUNCTION public.reject_history_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;
CREATE TRIGGER invitation_extensions_append_only BEFORE UPDATE OR DELETE ON public.invitation_extensions
  FOR EACH ROW EXECUTE FUNCTION public.reject_history_change();
CREATE TRIGGER voucher_redemptions_append_only BEFORE UPDATE ON public.voucher_redemptions
  FOR EACH ROW EXECUTE FUNCTION public.reject_history_change();

-- Customer media: the photo limit from the purchase snapshot applies across all sections.
CREATE FUNCTION public.guard_invitation_media() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  purchase public.orders%ROWTYPE;
  used integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Invitation media rows are immutable' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO target FROM public.invitations WHERE id = NEW.invitation_id FOR UPDATE;
  IF target.status NOT IN ('DRAFT', 'ACTIVE') OR target.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Media can only be added to an editable invitation' USING ERRCODE = '23514';
  END IF;
  IF target.user_id IS NULL OR NEW.object_key NOT LIKE target.user_id::text || '/' || target.id::text || '/%' THEN
    RAISE EXCEPTION 'Media key must belong to the invitation owner' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO purchase FROM public.orders WHERE id = target.initial_order_id;
  SELECT count(*) INTO used FROM public.invitation_media WHERE invitation_id = NEW.invitation_id AND media_type = NEW.media_type;
  IF NEW.media_type = 'PHOTO' AND used >= purchase.max_photos_snapshot THEN
    RAISE EXCEPTION 'Photo limit of % reached for this invitation', purchase.max_photos_snapshot USING ERRCODE = '23514';
  END IF;
  IF NEW.media_type = 'MUSIC' AND (used >= 1 OR NEW.file_size > purchase.max_music_size_snapshot) THEN
    RAISE EXCEPTION 'Music is limited to one file within the purchased size' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER guard_invitation_media BEFORE INSERT OR UPDATE ON public.invitation_media
  FOR EACH ROW EXECUTE FUNCTION public.guard_invitation_media();

-- Refunds: explicit state machine; amounts never exceed 80% of the paid amount (rounding policy TBD).
CREATE FUNCTION public.guard_refund() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  paid public.orders%ROWTYPE;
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
      RAISE EXCEPTION 'Extension refunds await a policy decision' USING ERRCODE = '23514';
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
CREATE TRIGGER guard_refund BEFORE INSERT OR UPDATE OR DELETE ON public.refunds
  FOR EACH ROW EXECUTE FUNCTION public.guard_refund();

-- Vouchers: usage limits are enforced under a row lock on the voucher.
CREATE FUNCTION public.guard_voucher_redemption() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  offer public.vouchers%ROWTYPE;
  target public.orders%ROWTYPE;
  total integer;
  mine integer;
BEGIN
  SELECT * INTO offer FROM public.vouchers WHERE id = NEW.voucher_id FOR UPDATE;
  SELECT * INTO target FROM public.orders WHERE id = NEW.order_id;
  IF offer.status <> 'ACTIVE' OR NEW.created_at < offer.valid_from OR NEW.created_at >= offer.valid_until THEN
    RAISE EXCEPTION 'Voucher is not valid' USING ERRCODE = '23514';
  END IF;
  IF target.user_id IS DISTINCT FROM NEW.user_id OR target.discount_idr <> NEW.amount
     OR target.status NOT IN ('PENDING', 'PAID') OR target.price_snapshot < offer.min_purchase_idr THEN
    RAISE EXCEPTION 'Voucher redemption must match its order' USING ERRCODE = '23514';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE user_id = NEW.user_id) INTO total, mine
    FROM public.voucher_redemptions WHERE voucher_id = NEW.voucher_id;
  IF (offer.usage_limit IS NOT NULL AND total >= offer.usage_limit) OR mine >= offer.per_user_limit THEN
    RAISE EXCEPTION 'Voucher usage limit reached' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER guard_voucher_redemption BEFORE INSERT ON public.voucher_redemptions
  FOR EACH ROW EXECUTE FUNCTION public.guard_voucher_redemption();

-- Lifecycle operations ------------------------------------------------------------------------------

-- Creates a pending order with snapshots copied from the current catalog. Snapshots never change later.
CREATE FUNCTION public.create_order(
  customer uuid, kind public."OrderType", reference text, sale_version uuid, offer uuid, invitation uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  item public.templates%ROWTYPE;
  package public.bundles%ROWTYPE;
  target public.invitations%ROWTYPE;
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
  ELSE
    SELECT * INTO target FROM public.invitations WHERE id = invitation FOR SHARE;
    IF NOT FOUND OR target.user_id IS DISTINCT FROM customer OR target.template_version_id <> sale_version THEN
      RAISE EXCEPTION 'Extension must target the customer invitation' USING ERRCODE = '23514';
    END IF;
    IF target.first_published_at IS NULL OR target.status NOT IN ('ACTIVE', 'EXPIRED') OR target.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'Only published, non-trashed invitations can be extended' USING ERRCODE = '23514';
    END IF;
    SELECT t.* INTO item FROM public.templates t JOIN public.template_versions v ON v.template_id = t.id WHERE v.id = sale_version;
    IF item.status = 'REMOVED' THEN RAISE EXCEPTION 'Template was removed from the catalog' USING ERRCODE = '23514'; END IF;
    IF NOT package.extension_enabled OR package.extension_price IS NULL THEN
      RAISE EXCEPTION 'Bundle does not offer extensions' USING ERRCODE = '23514';
    END IF;
    offer_price := package.extension_price;
  END IF;

  INSERT INTO public.orders (merchant_order_ref, user_id, order_type, template_version_id, bundle_id, extends_invitation_id,
    price_snapshot, amount_idr, duration_snapshot, activation_window_snapshot, max_photos_snapshot, max_music_size_snapshot,
    features_snapshot, template_name_snapshot, bundle_name_snapshot)
  VALUES (reference, customer, kind, sale_version, offer, invitation, offer_price, offer_price, package.duration_days,
    package.activation_window_days, package.max_photos, package.max_music_size, package.features, item.name, package.name)
  RETURNING id INTO created;
  RETURN created;
END
$fn$;

-- Applies a paid extension once: new expiry = max(now, expired_at) + snapshot duration.
CREATE FUNCTION public.apply_invitation_extension(
  extension_order uuid, actor uuid DEFAULT NULL, note text DEFAULT NULL, at timestamptz DEFAULT clock_timestamp()
) RETURNS timestamptz
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  paid public.orders%ROWTYPE;
  target public.invitations%ROWTYPE;
  previous_expiry timestamptz;
  next_expiry timestamptz;
BEGIN
  IF actor IS NOT NULL THEN
    PERFORM public.require_database_admin(actor);
    IF nullif(btrim(note), '') IS NULL THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '23514'; END IF;
  END IF;
  SELECT * INTO paid FROM public.orders WHERE id = extension_order;
  IF paid.order_type IS DISTINCT FROM 'EXTENSION' OR paid.status IS DISTINCT FROM 'PAID' THEN
    RAISE EXCEPTION 'Only a paid extension order grants extra time' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO target FROM public.invitations WHERE id = paid.extends_invitation_id FOR UPDATE;
  SELECT new_expired_at INTO next_expiry FROM public.invitation_extensions WHERE order_id = extension_order;
  IF FOUND THEN RETURN next_expiry; END IF;
  IF target.status NOT IN ('ACTIVE', 'EXPIRED') OR target.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation is not eligible for extension' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.templates t JOIN public.template_versions v ON v.template_id = t.id
    WHERE v.id = target.template_version_id AND t.status = 'REMOVED';
  IF FOUND THEN RAISE EXCEPTION 'Template was removed from the catalog' USING ERRCODE = '23514'; END IF;

  previous_expiry := target.expired_at;
  next_expiry := greatest(at, target.expired_at) + make_interval(days => paid.duration_snapshot);
  UPDATE public.invitations SET expired_at = next_expiry, purge_at = NULL,
    status = 'ACTIVE', updated_at = clock_timestamp() WHERE id = target.id;
  INSERT INTO public.invitation_extensions (invitation_id, order_id, previous_expired_at, new_expired_at, applied_by, reason)
    VALUES (target.id, extension_order, previous_expiry, next_expiry, actor, note);
  IF actor IS NOT NULL THEN
    INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, previous_values, new_values, reason)
      VALUES (actor, 'APPLY_INVITATION_EXTENSION', 'invitation', target.id::text,
        jsonb_build_object('expiredAt', previous_expiry), jsonb_build_object('expiredAt', next_expiry, 'orderId', extension_order), note);
  END IF;
  RETURN next_expiry;
END
$fn$;

-- Idempotent entitlement after the server verified the gateway result (signature, status, order id, amount).
-- A duplicate notification returns the existing entitlement and never creates a second one.
CREATE FUNCTION public.confirm_order_payment(
  paid_order uuid, transaction_ref text, payment_method text, raw_status text, paid_amount bigint, at timestamptz DEFAULT clock_timestamp()
) RETURNS TABLE (invitation_id uuid, extension_applied boolean, replayed boolean)
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.orders%ROWTYPE;
  existing public.payments%ROWTYPE;
  created uuid;
BEGIN
  SELECT * INTO target FROM public.orders WHERE id = paid_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002'; END IF;
  IF target.amount_idr <> paid_amount THEN
    RAISE EXCEPTION 'Paid amount does not match the order' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO existing FROM public.payments WHERE order_id = paid_order AND status IN ('VERIFIED', 'REFUNDED');
  IF FOUND THEN
    IF existing.gateway_transaction_id <> transaction_ref THEN
      RAISE EXCEPTION 'Order was already paid by another transaction' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT
      CASE WHEN target.order_type = 'PURCHASE' THEN (SELECT i.id FROM public.invitations i WHERE i.initial_order_id = paid_order)
        ELSE target.extends_invitation_id END,
      EXISTS (SELECT 1 FROM public.invitation_extensions e WHERE e.order_id = paid_order), true;
    RETURN;
  END IF;
  IF target.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Order is % and cannot be paid', target.status USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.payments (order_id, gateway_transaction_id, method, gateway_status, status, amount_idr, verified_at)
    VALUES (paid_order, transaction_ref, payment_method, raw_status, 'VERIFIED', paid_amount, at);
  UPDATE public.orders SET status = 'PAID', paid_at = at, updated_at = clock_timestamp() WHERE id = paid_order;

  IF target.order_type = 'PURCHASE' THEN
    INSERT INTO public.invitations (user_id, initial_order_id, template_version_id, slug, activation_deadline)
      VALUES (target.user_id, paid_order, target.template_version_id,
        'undangan-' || left(replace(paid_order::text, '-', ''), 12),
        at + make_interval(days => target.activation_window_snapshot))
      RETURNING id INTO created;
    RETURN QUERY SELECT created, false, false;
  ELSE
    BEGIN
      PERFORM public.apply_invitation_extension(paid_order, NULL, NULL, at);
      RETURN QUERY SELECT target.extends_invitation_id, true, false;
    EXCEPTION WHEN check_violation THEN
      -- Payment stays recorded; the extension waits for an eligible manual application by an admin.
      RETURN QUERY SELECT target.extends_invitation_id, false, false;
    END;
  END IF;
END
$fn$;

-- First publish starts the clock exactly once. Unpublish/republish never resets it.
CREATE FUNCTION public.publish_invitation(target_invitation uuid, owner uuid, at timestamptz DEFAULT clock_timestamp())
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

CREATE FUNCTION public.unpublish_invitation(target_invitation uuid, owner uuid) RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  UPDATE public.invitations SET is_published = false, updated_at = clock_timestamp()
    WHERE id = target_invitation AND user_id = owner AND status IN ('DRAFT', 'ACTIVE');
  IF NOT FOUND THEN RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002'; END IF;
END
$fn$;

-- Scheduled job: ACTIVE invitations past expiry become EXPIRED and are hidden (links redirect to homepage).
CREATE FUNCTION public.expire_invitations(at timestamptz DEFAULT clock_timestamp()) RETURNS integer
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  changed integer;
BEGIN
  UPDATE public.invitations SET status = 'EXPIRED', is_published = false,
    purge_at = greatest(coalesce(purge_at, '-infinity'), expired_at + interval '30 days'), updated_at = clock_timestamp()
    WHERE status = 'ACTIVE' AND expired_at <= at;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END
$fn$;

-- Purges one invitation's content after re-checking state under a row lock, so a concurrent valid
-- extension always wins. Until the PRD settles trash/expiry precedence, every applicable 30-day window
-- must have elapsed. Revoked (refunded) invitations are not purged until that retention policy is decided.
CREATE FUNCTION public.purge_invitation(target_invitation uuid, at timestamptz DEFAULT clock_timestamp()) RETURNS boolean
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  eligible timestamptz;
  item record;
BEGIN
  SELECT * INTO target FROM public.invitations WHERE id = target_invitation FOR UPDATE;
  IF NOT FOUND OR target.status IN ('PURGED', 'REVOKED') THEN RETURN false; END IF;
  IF target.status = 'ACTIVE' OR (target.status = 'DRAFT' AND target.deleted_at IS NULL) THEN RETURN false; END IF;
  IF target.status = 'EXPIRED' AND target.expired_at > at THEN RETURN false; END IF;
  eligible := greatest(
    CASE WHEN target.status = 'EXPIRED' THEN target.expired_at + interval '30 days' ELSE '-infinity'::timestamptz END,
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

-- Refund review. Pre-publish requests are eligible for up to 80%; post-publish refunds are never
-- approved automatically and stay blocked here until that policy is decided.
CREATE FUNCTION public.review_refund(actor uuid, target_refund uuid, approve boolean, amount bigint, note text)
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
  -- Lock order: invitation, then refund (publish_invitation takes the same invitation lock).
  SELECT i.* INTO target FROM public.invitations i WHERE i.initial_order_id = request.order_id FOR UPDATE;
  SELECT * INTO request FROM public.refunds WHERE id = target_refund FOR UPDATE;
  IF request.status <> 'REQUESTED' THEN RAISE EXCEPTION 'Refund was already reviewed' USING ERRCODE = '23514'; END IF;
  IF approve AND target.first_published_at IS NOT NULL THEN
    RAISE EXCEPTION 'Post-publish refunds require a manual policy decision' USING ERRCODE = '23514';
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

-- Completes a refund only from a verified gateway result; idempotent for the same gateway reference.
CREATE FUNCTION public.complete_refund(target_refund uuid, reference text, at timestamptz DEFAULT clock_timestamp())
RETURNS boolean
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  request public.refunds%ROWTYPE;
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
  UPDATE public.invitations SET status = 'REVOKED', revoked_at = at, is_published = false, updated_at = clock_timestamp()
    WHERE initial_order_id = request.order_id AND status IN ('DRAFT', 'ACTIVE');
  RETURN true;
END
$fn$;

-- Security: no direct client access; the server role works through these tables and functions.
DO $security$
DECLARE
  relation_name text;
  procedure_name regprocedure;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'orders', 'payments', 'invitations', 'invitation_extensions', 'invitation_media', 'refunds',
    'vouchers', 'voucher_redemptions', 'platform_settings'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', relation_name);
  END LOOP;
  FOR procedure_name IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'guard_order', 'guard_payment', 'guard_invitation', 'reject_history_change', 'guard_invitation_media',
      'guard_refund', 'guard_voucher_redemption', 'create_order', 'apply_invitation_extension', 'confirm_order_payment',
      'publish_invitation', 'unpublish_invitation', 'expire_invitations', 'purge_invitation', 'review_refund', 'complete_refund'
    )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', procedure_name);
  END LOOP;
END
$security$;

COMMIT;
