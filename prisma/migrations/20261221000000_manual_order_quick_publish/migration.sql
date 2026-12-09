BEGIN;
SET LOCAL search_path = public;

-- Assisted Order PRD v1.4, owner decision (2026-12-08): a simpler flow for WhatsApp orders. After the payment is
-- verified the admin edits the invitation and publishes it directly; the review steps and the recorded customer
-- approval stay available but are optional. Payment verification, content completeness, refund and deadline guards
-- (publish_invitation) are unchanged.

-- An approval is still required to mark an order "ready to publish", but no longer to publish it.
ALTER TABLE public.manual_orders DROP CONSTRAINT manual_orders_approval_check;
ALTER TABLE public.manual_orders ADD CONSTRAINT manual_orders_approval_check CHECK (
  (production_status <> 'READY_TO_PUBLISH' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL))
  AND (approved_at IS NULL) = (approved_by IS NULL));

CREATE OR REPLACE FUNCTION public.publish_manual_order(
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
  IF production.production_status = 'CANCELLED' THEN
    RAISE EXCEPTION 'Invitation cannot be published: the order is cancelled' USING ERRCODE = '23514';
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

REVOKE ALL ON FUNCTION public.publish_manual_order(uuid, uuid, integer, text, timestamptz) FROM PUBLIC, anon, authenticated;

COMMIT;
