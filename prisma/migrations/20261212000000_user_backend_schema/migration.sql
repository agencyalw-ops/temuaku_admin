BEGIN;
SET LOCAL search_path = public;

-- User Backend PRD §04: extends the shared admin schema (no duplicate models).
-- 1. invitations.slug stays NULL until the first publication reserves it from the couple names. A slug never changes
--    once set and invitation rows are never deleted (purge keeps the row), so an old link cannot be taken over.
-- 2. invitations.revision is the optimistic-concurrency token for the editor and lifecycle actions. A trigger raises
--    it on every update, so any change (customer, admin or scheduled job) invalidates stale clients.
-- 3. entitlement_events is an append-only lifecycle log written by triggers, whichever path changed the row.
-- 4. payment_attempts (Snap sessions), payment_events (redacted gateway notifications), idempotency_keys and
--    customer_media_uploads (photo/music quota reservations) support checkout, webhooks and uploads.

-- Invitations -----------------------------------------------------------------------------------------------------
ALTER TABLE public.invitations ALTER COLUMN slug DROP NOT NULL;
UPDATE public.invitations SET slug = NULL
  WHERE first_published_at IS NULL AND status <> 'PURGED' AND slug ~ '^undangan-[0-9a-f]{12}$';
ALTER TABLE public.invitations ADD COLUMN revision integer NOT NULL DEFAULT 0;
ALTER TABLE public.invitations ADD CONSTRAINT invitations_revision_check CHECK (revision >= 0);
CREATE INDEX invitations_user_id_status_idx ON public.invitations (user_id, status);
CREATE INDEX invitations_activation_deadline_idx ON public.invitations (activation_deadline) WHERE status = 'DRAFT';

CREATE FUNCTION public.track_invitation_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  IF OLD.slug IS NOT NULL AND NEW.slug IS DISTINCT FROM OLD.slug THEN
    RAISE EXCEPTION 'Invitation slug is permanent once reserved' USING ERRCODE = '23514';
  END IF;
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END
$fn$;
-- Fires before guard_invitation (alphabetical order); revision is never taken from the statement.
CREATE TRIGGER a_track_invitation_revision BEFORE UPDATE ON public.invitations
  FOR EACH ROW EXECUTE FUNCTION public.track_invitation_revision();

-- Entitlement events ----------------------------------------------------------------------------------------------
CREATE TABLE public.entitlement_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  invitation_id uuid NOT NULL,
  order_id uuid,
  event_type text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT entitlement_events_pkey PRIMARY KEY (id),
  CONSTRAINT entitlement_events_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES public.invitations(id) ON DELETE RESTRICT,
  CONSTRAINT entitlement_events_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE RESTRICT,
  CONSTRAINT entitlement_events_type_check CHECK (event_type IN (
    'FULFILLED', 'FIRST_PUBLISHED', 'PUBLISHED', 'UNPUBLISHED', 'EXPIRED', 'ACTIVATION_EXPIRED', 'DEADLINE_EXTENDED',
    'REOPENED', 'EXTENDED', 'REACTIVATED', 'TRASHED', 'RESTORED', 'REVOKED', 'PURGED')),
  CONSTRAINT entitlement_events_details_check CHECK (jsonb_typeof(details) = 'object')
);
CREATE INDEX entitlement_events_invitation_id_occurred_at_idx ON public.entitlement_events (invitation_id, occurred_at);
CREATE INDEX entitlement_events_order_id_idx ON public.entitlement_events (order_id);
-- An order grants its entitlement once: one fulfilment per purchase, one extension per extension order.
CREATE UNIQUE INDEX entitlement_events_one_grant_per_order ON public.entitlement_events (order_id, event_type)
  WHERE event_type IN ('FULFILLED', 'EXTENDED');
CREATE TRIGGER entitlement_events_append_only BEFORE UPDATE OR DELETE ON public.entitlement_events
  FOR EACH ROW EXECUTE FUNCTION public.reject_history_change();

CREATE FUNCTION public.record_invitation_events() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  kind text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.entitlement_events (invitation_id, order_id, event_type, details)
      VALUES (NEW.id, NEW.initial_order_id, 'FULFILLED', jsonb_build_object('activationDeadline', NEW.activation_deadline));
    RETURN NEW;
  END IF;
  IF OLD.first_published_at IS NULL AND NEW.first_published_at IS NOT NULL THEN
    INSERT INTO public.entitlement_events (invitation_id, event_type, details)
      VALUES (NEW.id, 'FIRST_PUBLISHED', jsonb_build_object('slug', NEW.slug, 'expiredAt', NEW.expired_at));
  ELSIF NEW.is_published AND NOT OLD.is_published THEN
    INSERT INTO public.entitlement_events (invitation_id, event_type) VALUES (NEW.id, 'PUBLISHED');
  ELSIF OLD.is_published AND NOT NEW.is_published AND NEW.status = OLD.status AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN
    INSERT INTO public.entitlement_events (invitation_id, event_type) VALUES (NEW.id, 'UNPUBLISHED');
  END IF;
  IF NEW.status <> OLD.status THEN
    kind := CASE
      WHEN NEW.status = 'EXPIRED' AND NEW.activation_expired_at IS NOT NULL THEN 'ACTIVATION_EXPIRED'
      WHEN NEW.status = 'EXPIRED' THEN 'EXPIRED'
      WHEN NEW.status = 'ACTIVE' AND OLD.status = 'EXPIRED' THEN 'REACTIVATED'
      WHEN NEW.status = 'DRAFT' THEN 'REOPENED'
      WHEN NEW.status IN ('REVOKED', 'PURGED') THEN NEW.status::text
    END;
    IF kind IS NOT NULL THEN
      INSERT INTO public.entitlement_events (invitation_id, event_type, details)
        VALUES (NEW.id, kind, jsonb_build_object('from', OLD.status));
    END IF;
  END IF;
  IF NEW.activation_deadline <> OLD.activation_deadline THEN
    INSERT INTO public.entitlement_events (invitation_id, event_type, details)
      VALUES (NEW.id, 'DEADLINE_EXTENDED', jsonb_build_object('from', OLD.activation_deadline, 'to', NEW.activation_deadline));
  END IF;
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    INSERT INTO public.entitlement_events (invitation_id, event_type, details)
      VALUES (NEW.id, 'TRASHED', jsonb_build_object('purgeAt', NEW.purge_at));
  ELSIF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    INSERT INTO public.entitlement_events (invitation_id, event_type) VALUES (NEW.id, 'RESTORED');
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER record_invitation_events AFTER INSERT OR UPDATE ON public.invitations
  FOR EACH ROW EXECUTE FUNCTION public.record_invitation_events();

CREATE FUNCTION public.record_extension_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  INSERT INTO public.entitlement_events (invitation_id, order_id, event_type, details)
    VALUES (NEW.invitation_id, NEW.order_id, 'EXTENDED',
      jsonb_build_object('from', NEW.previous_expired_at, 'to', NEW.new_expired_at, 'manual', NEW.applied_by IS NOT NULL));
  RETURN NEW;
END
$fn$;
CREATE TRIGGER record_extension_event AFTER INSERT ON public.invitation_extensions
  FOR EACH ROW EXECUTE FUNCTION public.record_extension_event();

-- Fulfilment no longer reserves a placeholder slug: the slug is chosen at first publication.
CREATE OR REPLACE FUNCTION public.confirm_order_payment(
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
    INSERT INTO public.invitations (user_id, initial_order_id, template_version_id, activation_deadline)
      VALUES (target.user_id, paid_order, target.template_version_id, at + make_interval(days => target.activation_window_snapshot))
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

-- Payments --------------------------------------------------------------------------------------------------------
-- One Snap session per attempt. The gateway order_id is attempt_ref (merchant ref + "-" + attempt number), so a retry
-- after an expired/failed attempt maps back to the same application order. At most one attempt is open at a time.
CREATE TABLE public.payment_attempts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  attempt_number integer NOT NULL,
  attempt_ref text NOT NULL,
  gateway text NOT NULL DEFAULT 'MIDTRANS',
  status text NOT NULL DEFAULT 'CREATING',
  gateway_status text,
  gateway_transaction_id text,
  snap_token text,
  redirect_url text,
  amount_idr bigint NOT NULL,
  expires_at timestamptz(6) NOT NULL,
  last_checked_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT payment_attempts_pkey PRIMARY KEY (id),
  CONSTRAINT payment_attempts_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE RESTRICT,
  CONSTRAINT payment_attempts_ref_check CHECK (attempt_ref ~ '^[A-Za-z0-9_-]{1,50}$' AND attempt_number BETWEEN 1 AND 20),
  CONSTRAINT payment_attempts_status_check CHECK (status IN ('CREATING', 'AMBIGUOUS', 'OPEN', 'SETTLED', 'FAILED', 'EXPIRED', 'CANCELLED')),
  CONSTRAINT payment_attempts_amount_check CHECK (amount_idr > 0),
  CONSTRAINT payment_attempts_redirect_check CHECK (redirect_url IS NULL OR redirect_url ~ '^https://')
);
CREATE UNIQUE INDEX payment_attempts_attempt_ref_key ON public.payment_attempts (attempt_ref);
CREATE UNIQUE INDEX payment_attempts_order_number_key ON public.payment_attempts (order_id, attempt_number);
CREATE UNIQUE INDEX payment_attempts_one_open_per_order ON public.payment_attempts (order_id)
  WHERE status IN ('CREATING', 'AMBIGUOUS', 'OPEN');
CREATE INDEX payment_attempts_status_updated_at_idx ON public.payment_attempts (status, updated_at);

CREATE TABLE public.payment_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  gateway text NOT NULL DEFAULT 'MIDTRANS',
  event_key text NOT NULL,
  order_id uuid,
  attempt_ref text,
  gateway_status text,
  payload_redacted jsonb NOT NULL,
  processing_status text NOT NULL DEFAULT 'RECEIVED',
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  received_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at timestamptz(6),
  CONSTRAINT payment_events_pkey PRIMARY KEY (id),
  CONSTRAINT payment_events_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE RESTRICT,
  CONSTRAINT payment_events_status_check CHECK (processing_status IN ('RECEIVED', 'PROCESSED', 'IGNORED', 'REJECTED', 'FAILED')),
  CONSTRAINT payment_events_payload_check CHECK (jsonb_typeof(payload_redacted) = 'object'),
  CONSTRAINT payment_events_attempts_check CHECK (attempts >= 0)
);
CREATE UNIQUE INDEX payment_events_gateway_event_key ON public.payment_events (gateway, event_key);
CREATE INDEX payment_events_order_id_idx ON public.payment_events (order_id);
CREATE INDEX payment_events_processing_status_received_at_idx ON public.payment_events (processing_status, received_at);

-- Idempotency -----------------------------------------------------------------------------------------------------
CREATE TABLE public.idempotency_keys (
  actor_scope text NOT NULL,
  operation text NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL DEFAULT 'COMPLETED',
  resource_id uuid,
  response jsonb,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz(6) NOT NULL,
  CONSTRAINT idempotency_keys_pkey PRIMARY KEY (actor_scope, operation, key),
  CONSTRAINT idempotency_keys_key_check CHECK (key ~ '^[A-Za-z0-9_.:-]{8,128}$' AND request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT idempotency_keys_status_check CHECK (status IN ('COMPLETED')),
  CONSTRAINT idempotency_keys_window_check CHECK (expires_at > created_at)
);
CREATE INDEX idempotency_keys_expires_at_idx ON public.idempotency_keys (expires_at);

-- Customer media --------------------------------------------------------------------------------------------------
ALTER TABLE public.invitation_media ADD COLUMN checksum text;
ALTER TABLE public.invitation_media
  ADD CONSTRAINT invitation_media_checksum_check CHECK (checksum IS NULL OR checksum ~ '^[0-9a-f]{64}$');

-- A reservation holds one photo (or the music) slot until it completes, expires or is cancelled. Pending reservations
-- count against the purchased limit, so concurrent uploads cannot exceed it. A replacement reserves nothing extra.
CREATE TABLE public.customer_media_uploads (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  invitation_id uuid NOT NULL,
  user_id uuid NOT NULL,
  slot_key text NOT NULL,
  media_type public."MediaType" NOT NULL,
  mime_type text NOT NULL,
  declared_size bigint NOT NULL,
  staging_key text NOT NULL,
  object_key text NOT NULL,
  replace_media_id uuid,
  media_id uuid,
  status text NOT NULL DEFAULT 'PENDING',
  expires_at timestamptz(6) NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT customer_media_uploads_pkey PRIMARY KEY (id),
  CONSTRAINT customer_media_uploads_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES public.invitations(id) ON DELETE RESTRICT,
  CONSTRAINT customer_media_uploads_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT customer_media_uploads_status_check CHECK (status IN ('PENDING', 'COMPLETED', 'EXPIRED', 'CANCELLED', 'FAILED')),
  CONSTRAINT customer_media_uploads_size_check CHECK (declared_size > 0),
  CONSTRAINT customer_media_uploads_slot_check CHECK (slot_key ~ '^[a-z][a-z0-9_]{0,63}(?:\[[0-9]{1,2}\])?$'),
  CONSTRAINT customer_media_uploads_key_check CHECK (
    object_key LIKE user_id::text || '/' || invitation_id::text || '/%' AND staging_key LIKE 'customer/' || id::text || '/%'),
  CONSTRAINT customer_media_uploads_completed_check CHECK (status <> 'COMPLETED' OR media_id IS NOT NULL)
);
CREATE UNIQUE INDEX customer_media_uploads_object_key_key ON public.customer_media_uploads (object_key);
CREATE INDEX customer_media_uploads_invitation_id_status_idx ON public.customer_media_uploads (invitation_id, status);
CREATE INDEX customer_media_uploads_status_expires_at_idx ON public.customer_media_uploads (status, expires_at);
CREATE UNIQUE INDEX customer_media_uploads_one_replacement ON public.customer_media_uploads (replace_media_id)
  WHERE status = 'PENDING' AND replace_media_id IS NOT NULL;

CREATE FUNCTION public.guard_customer_media_upload() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  purchase public.orders%ROWTYPE;
  used integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.invitation_id, NEW.user_id, NEW.slot_key, NEW.media_type, NEW.object_key, NEW.staging_key, NEW.replace_media_id, NEW.declared_size)
       IS DISTINCT FROM (OLD.invitation_id, OLD.user_id, OLD.slot_key, OLD.media_type, OLD.object_key, OLD.staging_key, OLD.replace_media_id, OLD.declared_size) THEN
      RAISE EXCEPTION 'Upload reservations are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'PENDING' AND NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'Closed upload reservations are final' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- Same lock as guard_invitation_media: the invitation row serializes quota checks.
  SELECT * INTO target FROM public.invitations WHERE id = NEW.invitation_id FOR UPDATE;
  IF target.user_id IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'Upload must belong to the invitation owner' USING ERRCODE = '23514';
  END IF;
  IF target.status NOT IN ('DRAFT', 'ACTIVE') OR target.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Media can only be added to an editable invitation' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'PENDING' OR NEW.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'A new upload reservation must be pending' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO purchase FROM public.orders WHERE id = target.initial_order_id;
  IF NEW.media_type = 'MUSIC' AND NEW.declared_size > purchase.max_music_size_snapshot THEN
    RAISE EXCEPTION 'Music is limited to one file within the purchased size' USING ERRCODE = '23514';
  END IF;
  IF NEW.replace_media_id IS NOT NULL THEN
    PERFORM 1 FROM public.invitation_media WHERE id = NEW.replace_media_id AND invitation_id = NEW.invitation_id
      AND media_type = NEW.media_type;
    IF NOT FOUND THEN RAISE EXCEPTION 'Replaced media must belong to the invitation' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  SELECT (SELECT count(*) FROM public.invitation_media m WHERE m.invitation_id = NEW.invitation_id AND m.media_type = NEW.media_type)
       + (SELECT count(*) FROM public.customer_media_uploads u WHERE u.invitation_id = NEW.invitation_id
           AND u.media_type = NEW.media_type AND u.status = 'PENDING' AND u.replace_media_id IS NULL AND u.expires_at > clock_timestamp())
    INTO used;
  IF NEW.media_type = 'PHOTO' AND used >= purchase.max_photos_snapshot THEN
    RAISE EXCEPTION 'Photo limit of % reached for this invitation', purchase.max_photos_snapshot USING ERRCODE = '23514';
  END IF;
  IF NEW.media_type = 'MUSIC' AND used >= 1 THEN
    RAISE EXCEPTION 'Music is limited to one file within the purchased size' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER guard_customer_media_upload BEFORE INSERT OR UPDATE ON public.customer_media_uploads
  FOR EACH ROW EXECUTE FUNCTION public.guard_customer_media_upload();

-- Other indexes recommended by §04 --------------------------------------------------------------------------------
CREATE INDEX refunds_order_id_status_idx ON public.refunds (order_id, status);
CREATE INDEX refunds_requested_by_created_at_idx ON public.refunds (requested_by, created_at);
CREATE INDEX invitations_user_id_created_at_idx ON public.invitations (user_id, created_at);

-- Security: server-only tables, no client grants (deny by default) -------------------------------------------------
DO $security$
DECLARE
  relation_name text;
  procedure_name regprocedure;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['entitlement_events', 'payment_attempts', 'payment_events', 'idempotency_keys', 'customer_media_uploads'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', relation_name);
  END LOOP;
  FOR procedure_name IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'track_invitation_revision', 'record_invitation_events', 'record_extension_event', 'confirm_order_payment',
      'guard_customer_media_upload')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', procedure_name);
  END LOOP;
END
$security$;

COMMIT;
