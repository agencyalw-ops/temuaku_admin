BEGIN;
SET LOCAL search_path = public;

-- Customer phone number (registration form, Profil page). Stored only as +628… (Indonesian mobile, 10–13 digits in the
-- 08… form); the frontend and the user API normalize before saving. Optional: Google sign-ups and accounts created
-- before this change have none until the customer adds it.
-- The registration form sends it as Supabase user metadata (phone_number). ensure_customer_profile copies it once,
-- when the profile is created; later changes come only from PATCH /api/user/profile. A malformed value is ignored.
-- Rollback: DROP FUNCTION public.ensure_customer_profile(uuid, text, text, text); recreate the three-argument function
--           from 20261211000000_user_accounts; ALTER TABLE public.profiles DROP COLUMN phone;
ALTER TABLE public.profiles ADD COLUMN phone text,
  ADD CONSTRAINT profiles_phone_check CHECK (phone ~ '^\+628[1-9][0-9]{7,10}$');

-- account_phone has a default so callers that pass three arguments keep working while the new code deploys.
DROP FUNCTION public.ensure_customer_profile(uuid, text, text);
CREATE FUNCTION public.ensure_customer_profile(account uuid, account_email text, display_name text, account_phone text DEFAULT NULL)
RETURNS TABLE (role public."ProfileRole", status public."ProfileStatus", full_name text, email text, avatar_url text, created_at timestamptz)
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, phone)
    VALUES (account, left(coalesce(nullif(btrim(display_name), ''), split_part(account_email, '@', 1)), 120), account_email,
            CASE WHEN account_phone ~ '^\+628[1-9][0-9]{7,10}$' THEN account_phone END)
    ON CONFLICT (id) DO NOTHING;
  UPDATE public.profiles p SET email = account_email, updated_at = clock_timestamp()
    WHERE p.id = account AND p.email IS DISTINCT FROM account_email;
  RETURN QUERY SELECT p.role, p.status, p.full_name, p.email, p.avatar_url, p.created_at FROM public.profiles p WHERE p.id = account;
END
$fn$;
REVOKE ALL ON FUNCTION public.ensure_customer_profile(uuid, text, text, text) FROM PUBLIC, anon, authenticated;

COMMIT;
