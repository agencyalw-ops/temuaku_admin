BEGIN;
SET LOCAL search_path = public;

-- User Backend PRD §03: customer accounts.
-- 1. Profiles are created lazily on the first verified API call (role USER, status ACTIVE are column defaults and
--    never come from a request). ensure_customer_profile keeps the email in sync after Supabase re-verification.
-- 2. Account deletion is a request only. The deletion/backup policy is still open (PRD §21), so nothing is revoked
--    or removed automatically; an admin processes the request once the policy exists. Financial history stays.

CREATE TYPE "AccountDeletionStatus" AS ENUM ('REQUESTED', 'CANCELLED', 'COMPLETED', 'REJECTED');

CREATE TABLE public.account_deletion_requests (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  status "AccountDeletionStatus" NOT NULL DEFAULT 'REQUESTED',
  reason text NOT NULL DEFAULT '',
  processed_by uuid,
  processed_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT account_deletion_requests_pkey PRIMARY KEY (id),
  CONSTRAINT account_deletion_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT account_deletion_requests_processed_by_fkey FOREIGN KEY (processed_by) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT account_deletion_requests_reason_check CHECK (char_length(reason) <= 1000),
  CONSTRAINT account_deletion_requests_processed_check CHECK (
    (status IN ('REQUESTED', 'CANCELLED')) OR (processed_by IS NOT NULL AND processed_at IS NOT NULL))
);
CREATE UNIQUE INDEX account_deletion_requests_one_open ON public.account_deletion_requests (user_id) WHERE status = 'REQUESTED';
CREATE INDEX account_deletion_requests_status_created_at_idx ON public.account_deletion_requests (status, created_at);

-- Creates the customer profile if missing and returns the server-controlled role and status.
CREATE FUNCTION public.ensure_customer_profile(account uuid, account_email text, display_name text)
RETURNS TABLE (role public."ProfileRole", status public."ProfileStatus", full_name text, email text, avatar_url text, created_at timestamptz)
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  INSERT INTO public.profiles (id, full_name, email)
    VALUES (account, left(coalesce(nullif(btrim(display_name), ''), split_part(account_email, '@', 1)), 120), account_email)
    ON CONFLICT (id) DO NOTHING;
  UPDATE public.profiles p SET email = account_email, updated_at = clock_timestamp()
    WHERE p.id = account AND p.email IS DISTINCT FROM account_email;
  RETURN QUERY SELECT p.role, p.status, p.full_name, p.email, p.avatar_url, p.created_at FROM public.profiles p WHERE p.id = account;
END
$fn$;

ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_deletion_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ensure_customer_profile(uuid, text, text) FROM PUBLIC, anon, authenticated;

COMMIT;
