BEGIN;
SET LOCAL search_path = public;

-- Operational gaps before production:
-- 1. Unpaid checkouts expire after order.pending_ttl_minutes (default 1440 = Midtrans Snap default, range 15-10080)
--    plus a fixed 60-minute grace, so they stop holding voucher quota. The grace covers the gap between order creation
--    and the Snap token clock, so a payment settled at the end of the Snap window is never rejected.
-- 2. run_business_jobs() bundles every scheduled lifecycle step for one cron entry.
-- 3. admin_rate_hit() keeps admin API rate limits in PostgreSQL so they hold across server instances.

CREATE FUNCTION public.expire_pending_orders(at timestamptz DEFAULT clock_timestamp()) RETURNS integer
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  cutoff timestamptz := at - make_interval(mins => public.platform_setting_integer('order.pending_ttl_minutes', 1440, 15, 10080) + 60);
  changed integer;
BEGIN
  -- Orders are locked and rechecked first, so an order paid concurrently keeps its payment rows untouched.
  WITH expired AS (
    UPDATE public.orders SET status = 'EXPIRED', updated_at = clock_timestamp()
      WHERE status = 'PENDING' AND created_at <= cutoff RETURNING id
  ), closed AS (
    UPDATE public.payments SET status = 'EXPIRED', updated_at = clock_timestamp()
      WHERE status = 'PENDING' AND order_id IN (SELECT id FROM expired) RETURNING id
  )
  SELECT count(*) INTO changed FROM expired;
  RETURN changed;
END
$fn$;

-- purge_invitation rechecks every retention window, so a row whose purge_at passed early is simply skipped.
CREATE FUNCTION public.purge_due_invitations(at timestamptz DEFAULT clock_timestamp(), batch integer DEFAULT 200) RETURNS integer
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  item record;
  purged integer := 0;
BEGIN
  FOR item IN SELECT id FROM public.invitations WHERE status <> 'PURGED' AND purge_at <= at ORDER BY purge_at, id LIMIT batch LOOP
    IF public.purge_invitation(item.id, at) THEN purged := purged + 1; END IF;
  END LOOP;
  RETURN purged;
END
$fn$;

CREATE FUNCTION public.run_business_jobs(at timestamptz DEFAULT clock_timestamp()) RETURNS jsonb
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  orders_expired integer := public.expire_pending_orders(at);
  invitations_expired integer := public.expire_invitations(at);
  activations_expired integer := public.expire_activation_deadlines(at);
  invitations_purged integer := public.purge_due_invitations(at);
BEGIN
  RETURN jsonb_build_object('expiredOrders', orders_expired, 'expiredInvitations', invitations_expired,
    'expiredActivations', activations_expired, 'purgedInvitations', invitations_purged);
END
$fn$;

CREATE TABLE public.admin_rate_limits (
  bucket text PRIMARY KEY,
  window_ends timestamptz(6) NOT NULL,
  hits integer NOT NULL
);

CREATE FUNCTION public.admin_rate_hit(bucket_key text, max_hits integer, window_seconds integer DEFAULT 60) RETURNS boolean
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  current integer;
BEGIN
  INSERT INTO public.admin_rate_limits AS r (bucket, window_ends, hits)
    VALUES (bucket_key, clock_timestamp() + make_interval(secs => window_seconds), 1)
  ON CONFLICT (bucket) DO UPDATE SET
    hits = CASE WHEN r.window_ends <= clock_timestamp() THEN 1 ELSE r.hits + 1 END,
    window_ends = CASE WHEN r.window_ends <= clock_timestamp() THEN EXCLUDED.window_ends ELSE r.window_ends END
  RETURNING hits INTO current;
  RETURN current <= max_hits;
END
$fn$;

ALTER TABLE public.admin_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_rate_limits FROM PUBLIC, anon, authenticated;

DO $security$
DECLARE
  procedure_name regprocedure;
BEGIN
  FOR procedure_name IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'expire_pending_orders', 'purge_due_invitations', 'run_business_jobs', 'admin_rate_hit'
    )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', procedure_name);
  END LOOP;
END
$security$;

COMMIT;
