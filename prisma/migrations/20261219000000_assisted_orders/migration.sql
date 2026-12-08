BEGIN;
SET LOCAL search_path = public;

-- Assisted Order PRD v1.4 (stage 2a): orders taken by an admin over WhatsApp, paid by bank transfer or QRIS and
-- verified by an admin against the real incoming funds, then produced, approved by the customer and published by an
-- admin. Orders stay immutable financial history (guard_order is unchanged): everything an admin changes while
-- producing the invitation lives in manual_orders. Customers need no account: an order may name a verified account
-- (its invitation then also shows in that customer's dashboard) or only a WhatsApp contact.

-- A WhatsApp contact is not an authenticated user. It is never used to sign in or to claim an account.
CREATE TABLE public.order_contacts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  display_name text NOT NULL,
  whatsapp_number text NOT NULL,
  linked_user_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT order_contacts_pkey PRIMARY KEY (id),
  CONSTRAINT order_contacts_linked_user_id_fkey FOREIGN KEY (linked_user_id) REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT order_contacts_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT order_contacts_name_check CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
  CONSTRAINT order_contacts_whatsapp_check CHECK (whatsapp_number ~ '^\+628[1-9][0-9]{7,10}$')
);
CREATE INDEX order_contacts_whatsapp_number_idx ON public.order_contacts (whatsapp_number);

-- Production of one WhatsApp order (one order = one invitation). version: optimistic concurrency for admin edits.
-- EXPIRED is not stored: it is read from the invitation.
CREATE TABLE public.manual_orders (
  order_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  order_source text NOT NULL DEFAULT 'WHATSAPP',
  service_mode text NOT NULL,
  production_status text NOT NULL DEFAULT 'NEW',
  assigned_admin_id uuid,
  approved_at timestamptz(6),
  approved_by uuid,
  approval_note text,
  version integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT manual_orders_pkey PRIMARY KEY (order_id),
  CONSTRAINT manual_orders_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE RESTRICT,
  CONSTRAINT manual_orders_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.order_contacts(id) ON DELETE RESTRICT,
  CONSTRAINT manual_orders_assigned_admin_id_fkey FOREIGN KEY (assigned_admin_id) REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT manual_orders_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT manual_orders_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT manual_orders_source_check CHECK (order_source IN ('WHATSAPP')),
  CONSTRAINT manual_orders_mode_check CHECK (service_mode IN ('ADMIN_ASSISTED', 'HYBRID', 'SELF_SERVICE')),
  CONSTRAINT manual_orders_status_check CHECK (production_status IN
    ('NEW', 'IN_PROGRESS', 'READY_FOR_REVIEW', 'REVISION', 'READY_TO_PUBLISH', 'PUBLISHED', 'CANCELLED')),
  -- Ready to publish (and published) only with a recorded customer approval.
  CONSTRAINT manual_orders_approval_check CHECK (
    (production_status NOT IN ('READY_TO_PUBLISH', 'PUBLISHED') OR (approved_at IS NOT NULL AND approved_by IS NOT NULL))
    AND (approved_at IS NULL) = (approved_by IS NULL)),
  CONSTRAINT manual_orders_note_check CHECK (approval_note IS NULL OR char_length(approval_note) <= 500),
  CONSTRAINT manual_orders_version_check CHECK (version >= 0)
);
CREATE INDEX manual_orders_status_updated_idx ON public.manual_orders (production_status, updated_at);
CREATE INDEX manual_orders_contact_id_idx ON public.manual_orders (contact_id);
CREATE INDEX manual_orders_assigned_admin_id_idx ON public.manual_orders (assigned_admin_id);

-- A verified bank/QRIS receipt. One receipt pays exactly one order; the same merchant transaction cannot be used twice.
-- Proof (an optional private file) alone never verifies a payment: the admin checks the merchant/bank account.
CREATE TABLE public.manual_payment_receipts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  provider text NOT NULL,
  merchant_account_id text NOT NULL,
  merchant_transaction_ref text NOT NULL,
  amount_idr bigint NOT NULL,
  received_at timestamptz(6) NOT NULL,
  proof_object_key text,
  verified_by uuid NOT NULL,
  verified_at timestamptz(6) NOT NULL,
  notes text,
  CONSTRAINT manual_payment_receipts_pkey PRIMARY KEY (id),
  CONSTRAINT manual_payment_receipts_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE RESTRICT,
  CONSTRAINT manual_payment_receipts_payment_id_fkey FOREIGN KEY (payment_id) REFERENCES public.payments(id) ON DELETE RESTRICT,
  CONSTRAINT manual_payment_receipts_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT manual_payment_receipts_provider_check CHECK (provider IN ('BANK_TRANSFER', 'QRIS')),
  CONSTRAINT manual_payment_receipts_refs_check CHECK (
    char_length(btrim(merchant_account_id)) BETWEEN 1 AND 80 AND char_length(btrim(merchant_transaction_ref)) BETWEEN 1 AND 120),
  CONSTRAINT manual_payment_receipts_amount_check CHECK (amount_idr > 0),
  CONSTRAINT manual_payment_receipts_notes_check CHECK (notes IS NULL OR char_length(notes) <= 500)
);
CREATE UNIQUE INDEX manual_payment_receipts_order_id_key ON public.manual_payment_receipts (order_id);
CREATE UNIQUE INDEX manual_payment_receipts_payment_id_key ON public.manual_payment_receipts (payment_id);
CREATE UNIQUE INDEX manual_payment_receipts_transaction_key
  ON public.manual_payment_receipts (provider, merchant_account_id, merchant_transaction_ref);
CREATE TRIGGER manual_payment_receipts_append_only BEFORE UPDATE OR DELETE ON public.manual_payment_receipts
  FOR EACH ROW EXECUTE FUNCTION public.reject_history_change();

-- Append-only production history of a WhatsApp order: who did what, when and why.
CREATE TABLE public.production_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  invitation_id uuid,
  event_type text NOT NULL,
  old_state text,
  new_state text,
  actor_id uuid NOT NULL,
  reason text,
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT production_events_pkey PRIMARY KEY (id),
  CONSTRAINT production_events_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE RESTRICT,
  CONSTRAINT production_events_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES public.invitations(id) ON DELETE RESTRICT,
  CONSTRAINT production_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT production_events_type_check CHECK (event_type IN
    ('CREATED', 'PAYMENT_VERIFIED', 'ASSIGNED', 'STATUS_CHANGED', 'APPROVED', 'REVISION_REQUESTED', 'PUBLISHED', 'CANCELLED')),
  CONSTRAINT production_events_reason_check CHECK (reason IS NULL OR char_length(reason) <= 500)
);
CREATE INDEX production_events_order_id_created_at_idx ON public.production_events (order_id, created_at);
CREATE TRIGGER production_events_append_only BEFORE UPDATE OR DELETE ON public.production_events
  FOR EACH ROW EXECUTE FUNCTION public.reject_history_change();

-- Takes a WhatsApp order. The offer is read from the catalog now and must still cost expected_amount (the price the
-- admin confirmed with the customer): a changed price is refused, never accepted silently. No voucher.
CREATE FUNCTION public.create_manual_order(
  actor uuid, contact uuid, reference text, sale_version uuid, offer uuid, expected_amount bigint, mode text
) RETURNS uuid
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  person public.order_contacts%ROWTYPE;
  item public.templates%ROWTYPE;
  package public.bundles%ROWTYPE;
  offer_price bigint;
  created uuid;
BEGIN
  PERFORM public.require_database_admin(actor);
  SELECT * INTO person FROM public.order_contacts WHERE id = contact;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contact not found' USING ERRCODE = 'P0002'; END IF;
  IF person.linked_user_id IS NOT NULL THEN
    PERFORM 1 FROM public.profiles WHERE id = person.linked_user_id AND status = 'ACTIVE';
    IF NOT FOUND THEN RAISE EXCEPTION 'The linked account is not active' USING ERRCODE = '23514'; END IF;
  END IF;
  SELECT * INTO package FROM public.bundles WHERE id = offer AND is_active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bundle is not available' USING ERRCODE = '23514'; END IF;
  SELECT t.* INTO item FROM public.templates t JOIN public.template_versions v ON v.template_id = t.id
    WHERE v.id = sale_version AND v.status = 'PUBLISHED' AND t.status = 'PUBLISHED' AND t.current_version_id = v.id FOR SHARE OF t;
  IF NOT FOUND THEN RAISE EXCEPTION 'Template version is not on sale' USING ERRCODE = '23514'; END IF;
  SELECT coalesce(tb.price_override, package.price) INTO offer_price FROM public.template_bundles tb
    WHERE tb.template_id = item.id AND tb.bundle_id = offer AND tb.is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bundle is not offered for this template' USING ERRCODE = '23514'; END IF;
  IF offer_price <> expected_amount THEN
    RAISE EXCEPTION 'Offer price changed' USING ERRCODE = '23514', DETAIL = offer_price::text;
  END IF;

  INSERT INTO public.orders (merchant_order_ref, user_id, order_type, template_version_id, bundle_id,
    price_snapshot, discount_idr, amount_idr, duration_snapshot, activation_window_snapshot, max_photos_snapshot,
    max_music_size_snapshot, features_snapshot, template_name_snapshot, bundle_name_snapshot)
  VALUES (reference, person.linked_user_id, 'PURCHASE', sale_version, offer, offer_price, 0, offer_price,
    package.duration_days, package.activation_window_days, package.max_photos, package.max_music_size, package.features,
    item.name, package.name)
  RETURNING id INTO created;
  INSERT INTO public.manual_orders (order_id, contact_id, service_mode, created_by) VALUES (created, contact, mode, actor);
  INSERT INTO public.production_events (order_id, event_type, new_state, actor_id)
    VALUES (created, 'CREATED', 'NEW', actor);
  RETURN created;
END
$fn$;

-- Records a verified bank/QRIS payment and fulfils the order in one transaction: payment, receipt, paid order, ledger
-- event and exactly one draft invitation. The amount must equal the order amount (mismatches are reconciled by hand).
-- Repeating the same receipt for the same order is a no-op that returns the same invitation.
CREATE FUNCTION public.confirm_manual_payment(
  actor uuid, paid_order uuid, receipt_provider text, account text, transaction_ref text, paid_amount bigint,
  received timestamptz, proof_key text DEFAULT NULL, note text DEFAULT NULL, at timestamptz DEFAULT clock_timestamp()
) RETURNS TABLE (invitation_id uuid, replayed boolean)
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.orders%ROWTYPE;
  production public.manual_orders%ROWTYPE;
  previous public.manual_payment_receipts%ROWTYPE;
  reference text := receipt_provider || ':' || btrim(account) || ':' || btrim(transaction_ref);
  payment uuid;
  created uuid;
BEGIN
  PERFORM public.require_database_admin(actor);
  SELECT * INTO target FROM public.orders WHERE id = paid_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO production FROM public.manual_orders WHERE order_id = paid_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only WhatsApp orders are paid manually' USING ERRCODE = '23514'; END IF;

  SELECT * INTO previous FROM public.manual_payment_receipts WHERE order_id = paid_order;
  IF FOUND THEN
    IF (previous.provider, previous.merchant_account_id, previous.merchant_transaction_ref)
       IS DISTINCT FROM (receipt_provider, btrim(account), btrim(transaction_ref)) THEN
      RAISE EXCEPTION 'Order was already paid by another transaction' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT (SELECT i.id FROM public.invitations i WHERE i.initial_order_id = paid_order), true;
    RETURN;
  END IF;
  IF target.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Order is % and cannot be paid', target.status USING ERRCODE = '23514';
  END IF;
  IF paid_amount <> target.amount_idr THEN
    RAISE EXCEPTION 'Paid amount does not match the order' USING ERRCODE = '23514';
  END IF;
  IF received > at THEN RAISE EXCEPTION 'Payment cannot be received in the future' USING ERRCODE = '23514'; END IF;

  INSERT INTO public.payments (order_id, gateway, gateway_transaction_id, method, gateway_status, status, amount_idr, verified_at)
    VALUES (paid_order, 'MANUAL', reference, receipt_provider, 'verified', 'VERIFIED', paid_amount, at)
    RETURNING id INTO payment;
  INSERT INTO public.manual_payment_receipts (order_id, payment_id, provider, merchant_account_id, merchant_transaction_ref,
    amount_idr, received_at, proof_object_key, verified_by, verified_at, notes)
    VALUES (paid_order, payment, receipt_provider, btrim(account), btrim(transaction_ref), paid_amount, received,
      proof_key, actor, at, nullif(btrim(note), ''));
  UPDATE public.orders SET status = 'PAID', paid_at = at, updated_at = clock_timestamp() WHERE id = paid_order;
  INSERT INTO public.payment_events (gateway, event_key, order_id, gateway_status, payload_redacted, processing_status, processed_at)
    VALUES ('MANUAL', reference, paid_order, 'verified',
      jsonb_build_object('provider', receipt_provider, 'amount', paid_amount::text, 'verifiedBy', actor), 'PROCESSED', at);
  INSERT INTO public.invitations (user_id, initial_order_id, template_version_id, activation_deadline)
    VALUES (target.user_id, paid_order, target.template_version_id, at + make_interval(days => target.activation_window_snapshot))
    RETURNING id INTO created;
  UPDATE public.manual_orders SET version = version + 1, updated_at = clock_timestamp() WHERE order_id = paid_order;
  INSERT INTO public.production_events (order_id, invitation_id, event_type, actor_id, reason)
    VALUES (paid_order, created, 'PAYMENT_VERIFIED', actor, nullif(btrim(note), ''));
  RETURN QUERY SELECT created, false;
END
$fn$;

-- Production steps, guarded here so no caller can jump states:
--   NEW -> IN_PROGRESS (paid only); IN_PROGRESS -> READY_FOR_REVIEW; READY_FOR_REVIEW -> REVISION | READY_TO_PUBLISH
--   (READY_TO_PUBLISH records the customer approval); REVISION -> IN_PROGRESS | READY_FOR_REVIEW;
--   READY_TO_PUBLISH -> IN_PROGRESS (changes after approval: the approval is cleared).
-- Publishing and cancelling have their own functions. expected_version must match (else 40001, stale).
CREATE FUNCTION public.advance_manual_order(
  actor uuid, target_order uuid, expected_version integer, next_state text, note text DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  production public.manual_orders%ROWTYPE;
  purchase public.orders%ROWTYPE;
  kind text := 'STATUS_CHANGED';
BEGIN
  PERFORM public.require_database_admin(actor);
  SELECT * INTO production FROM public.manual_orders WHERE order_id = target_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002'; END IF;
  IF production.version <> expected_version THEN RAISE EXCEPTION 'Stale manual order' USING ERRCODE = '40001'; END IF;
  SELECT * INTO purchase FROM public.orders WHERE id = target_order;
  IF purchase.status <> 'PAID' THEN RAISE EXCEPTION 'The order is not paid' USING ERRCODE = '23514'; END IF;
  IF NOT (
    (production.production_status = 'NEW' AND next_state = 'IN_PROGRESS')
    OR (production.production_status = 'IN_PROGRESS' AND next_state = 'READY_FOR_REVIEW')
    OR (production.production_status = 'READY_FOR_REVIEW' AND next_state IN ('REVISION', 'READY_TO_PUBLISH'))
    OR (production.production_status = 'REVISION' AND next_state IN ('IN_PROGRESS', 'READY_FOR_REVIEW'))
    OR (production.production_status = 'READY_TO_PUBLISH' AND next_state = 'IN_PROGRESS')
  ) THEN
    RAISE EXCEPTION 'Invalid production transition % -> %', production.production_status, next_state USING ERRCODE = '23514';
  END IF;
  IF next_state = 'READY_TO_PUBLISH' THEN
    IF nullif(btrim(note), '') IS NULL THEN
      RAISE EXCEPTION 'Customer approval needs a note' USING ERRCODE = '23514';
    END IF;
    kind := 'APPROVED';
  ELSIF next_state = 'REVISION' THEN
    kind := 'REVISION_REQUESTED';
  END IF;
  -- One statement, so the approval check sees the new state and the approval together. Leaving READY_TO_PUBLISH
  -- (changes after approval) clears the approval.
  UPDATE public.manual_orders SET production_status = next_state, version = version + 1, updated_at = clock_timestamp(),
    approved_at = CASE WHEN next_state = 'READY_TO_PUBLISH' THEN clock_timestamp() WHEN next_state = 'IN_PROGRESS' THEN NULL ELSE approved_at END,
    approved_by = CASE WHEN next_state = 'READY_TO_PUBLISH' THEN actor WHEN next_state = 'IN_PROGRESS' THEN NULL ELSE approved_by END,
    approval_note = CASE WHEN next_state = 'READY_TO_PUBLISH' THEN btrim(note) WHEN next_state = 'IN_PROGRESS' THEN NULL ELSE approval_note END
    WHERE order_id = target_order;
  INSERT INTO public.production_events (order_id, invitation_id, event_type, old_state, new_state, actor_id, reason)
    VALUES (target_order, (SELECT i.id FROM public.invitations i WHERE i.initial_order_id = target_order), kind,
      production.production_status, next_state, actor, nullif(btrim(note), ''));
  RETURN production.version + 1;
END
$fn$;

-- Publishes an approved WhatsApp order through the shared publication rules (paid order, no refund in progress,
-- activation deadline, unique slug, first-publication timer). Re-publishing never restarts the timer.
CREATE FUNCTION public.publish_manual_order(
  actor uuid, target_order uuid, expected_version integer, slug_base text DEFAULT NULL, at timestamptz DEFAULT clock_timestamp()
) RETURNS timestamptz
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  production public.manual_orders%ROWTYPE;
  target public.invitations%ROWTYPE;
  expires timestamptz;
BEGIN
  PERFORM public.require_database_admin(actor);
  SELECT * INTO production FROM public.manual_orders WHERE order_id = target_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002'; END IF;
  IF production.version <> expected_version THEN RAISE EXCEPTION 'Stale manual order' USING ERRCODE = '40001'; END IF;
  IF production.production_status NOT IN ('READY_TO_PUBLISH', 'PUBLISHED') THEN
    RAISE EXCEPTION 'Customer approval is required before publishing' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO target FROM public.invitations WHERE initial_order_id = target_order;
  IF NOT FOUND THEN RAISE EXCEPTION 'The order has no invitation yet' USING ERRCODE = '23514'; END IF;
  expires := public.publish_invitation(target.id, target.user_id, at, slug_base);
  UPDATE public.manual_orders SET production_status = 'PUBLISHED', version = version + 1, updated_at = clock_timestamp()
    WHERE order_id = target_order;
  INSERT INTO public.production_events (order_id, invitation_id, event_type, old_state, new_state, actor_id)
    VALUES (target_order, target.id, 'PUBLISHED', production.production_status, 'PUBLISHED', actor);
  RETURN expires;
END
$fn$;

-- Cancels an unpaid WhatsApp order. Paid orders follow the refund workflow instead.
CREATE FUNCTION public.cancel_manual_order(actor uuid, target_order uuid, expected_version integer, note text)
RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  production public.manual_orders%ROWTYPE;
  purchase public.orders%ROWTYPE;
BEGIN
  PERFORM public.require_database_admin(actor);
  IF nullif(btrim(note), '') IS NULL THEN RAISE EXCEPTION 'A reason is required' USING ERRCODE = '23514'; END IF;
  SELECT * INTO production FROM public.manual_orders WHERE order_id = target_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found' USING ERRCODE = 'P0002'; END IF;
  IF production.version <> expected_version THEN RAISE EXCEPTION 'Stale manual order' USING ERRCODE = '40001'; END IF;
  SELECT * INTO purchase FROM public.orders WHERE id = target_order FOR UPDATE;
  IF purchase.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Only unpaid orders can be cancelled here' USING ERRCODE = '23514';
  END IF;
  UPDATE public.orders SET status = 'CANCELLED', updated_at = clock_timestamp() WHERE id = target_order;
  UPDATE public.manual_orders SET production_status = 'CANCELLED', version = version + 1, updated_at = clock_timestamp()
    WHERE order_id = target_order;
  INSERT INTO public.production_events (order_id, event_type, old_state, new_state, actor_id, reason)
    VALUES (target_order, 'CANCELLED', production.production_status, 'CANCELLED', actor, btrim(note));
END
$fn$;

-- Unpaid WhatsApp orders wait for the bank transfer as long as needed; only an admin cancels them. Website orders
-- keep expiring after the pending TTL as before.
CREATE OR REPLACE FUNCTION public.expire_pending_orders(at timestamptz DEFAULT clock_timestamp()) RETURNS integer
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  cutoff timestamptz := at - make_interval(mins => public.platform_setting_integer('order.pending_ttl_minutes', 1440, 15, 10080) + 60);
  changed integer;
BEGIN
  WITH expired AS (
    UPDATE public.orders o SET status = 'EXPIRED', updated_at = clock_timestamp()
      WHERE o.status = 'PENDING' AND o.created_at <= cutoff
        AND NOT EXISTS (SELECT 1 FROM public.manual_orders m WHERE m.order_id = o.id)
      RETURNING o.id
  ), closed AS (
    UPDATE public.payments SET status = 'EXPIRED', updated_at = clock_timestamp()
      WHERE status = 'PENDING' AND order_id IN (SELECT id FROM expired) RETURNING id
  )
  SELECT count(*) INTO changed FROM expired;
  RETURN changed;
END
$fn$;

DO $security$
DECLARE
  relation_name text;
  procedure_name regprocedure;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['order_contacts', 'manual_orders', 'manual_payment_receipts', 'production_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', relation_name);
  END LOOP;
  FOR procedure_name IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'create_manual_order', 'confirm_manual_payment', 'advance_manual_order', 'publish_manual_order', 'cancel_manual_order',
      'expire_pending_orders'
    )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', procedure_name);
  END LOOP;
END
$security$;

COMMIT;
