-- User Backend PRD §10: publication, permanent slugs, trash and restore.
-- 1. publish_invitation(target, owner, at, slug_base) reserves the slug at the first publication, under the same
--    invitation lock. The base comes from the couple names (normalized again here); reserved routes are refused and a
--    collision gets a random suffix. Slugs are never reused: purged rows keep theirs (tombstone), so old links
--    cannot be taken over. There is no manual slug customization.
-- 2. A published or once-published invitation always has a slug (CHECK).
-- 3. trash_invitation / restore_invitation: owner-only, rechecked under lock. Restore keeps the original expiry and
--    always returns as unpublished.

-- Routes owned by the application. Mirrored in src/lib/server/user-api/slug.mjs (a test keeps both lists equal).
CREATE FUNCTION public.is_reserved_slug(candidate text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $fn$
  SELECT candidate = ANY (ARRAY[
    'about', 'account', 'admin', 'akun', 'api', 'assets', 'auth', 'bantuan', 'blog', 'catalog', 'checkout', 'contact', 'dashboard', 'demo',
    'editor', 'favicon', 'harga', 'health', 'help', 'invitations', 'katalog', 'kebijakan', 'kontak', 'login', 'logout',
    'masuk', 'media', 'orders', 'pesanan', 'preview', 'pricing', 'privacy', 'profil', 'profile', 'public', 'register',
    'robots', 'settings', 'signup', 'sitemap', 'static', 'support', 'syarat', 'templates', 'temuaku', 'tentang',
    'terms', 'undangan', 'webhooks', 'www'
  ]);
$fn$;

CREATE FUNCTION public.normalize_slug_base(input text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $fn$
  SELECT coalesce(nullif(btrim(left(btrim(regexp_replace(lower(coalesce(input, '')), '[^a-z0-9]+', '-', 'g'), '-'), 60), '-'), ''), 'undangan');
$fn$;

-- Rows published before this migration keep working: give them a generated permanent slug.
UPDATE public.invitations SET slug = 'undangan-' || left(replace(id::text, '-', ''), 10)
  WHERE slug IS NULL AND first_published_at IS NOT NULL;
ALTER TABLE public.invitations ADD CONSTRAINT invitations_published_slug_check
  CHECK (slug IS NOT NULL OR (first_published_at IS NULL AND NOT is_published));

DROP FUNCTION public.publish_invitation(uuid, uuid, timestamptz);
CREATE FUNCTION public.publish_invitation(
  target_invitation uuid, owner uuid, at timestamptz DEFAULT clock_timestamp(), slug_base text DEFAULT NULL
) RETURNS timestamptz
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  purchase public.orders%ROWTYPE;
  base text := public.normalize_slug_base(slug_base);
  candidate text;
  attempt integer := 0;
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
  SELECT * INTO purchase FROM public.orders WHERE id = target.initial_order_id FOR SHARE;
  IF purchase.status IS DISTINCT FROM 'PAID' THEN
    RAISE EXCEPTION 'The purchase is no longer paid' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.refunds WHERE order_id = target.initial_order_id AND status IN ('REQUESTED', 'APPROVED', 'PROCESSING');
  IF FOUND THEN RAISE EXCEPTION 'A refund is in progress for this invitation' USING ERRCODE = '23514'; END IF;

  -- Reserve the permanent slug once: base, then base-xxxxx with a random suffix.
  WHILE target.slug IS NULL LOOP
    attempt := attempt + 1;
    IF attempt > 12 THEN RAISE EXCEPTION 'Could not reserve a unique slug' USING ERRCODE = '40001'; END IF;
    candidate := CASE WHEN attempt = 1 AND NOT public.is_reserved_slug(base) THEN base
      ELSE left(base, 60) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 5) END;
    CONTINUE WHEN public.is_reserved_slug(candidate);
    BEGIN
      UPDATE public.invitations SET slug = candidate WHERE id = target.id;
      target.slug := candidate;
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END LOOP;

  IF target.first_published_at IS NULL THEN
    UPDATE public.invitations SET first_published_at = at, expired_at = at + make_interval(days => purchase.duration_snapshot),
      status = 'ACTIVE', is_published = true, updated_at = clock_timestamp() WHERE id = target.id
      RETURNING expired_at INTO target.expired_at;
  ELSE
    UPDATE public.invitations SET is_published = true, updated_at = clock_timestamp() WHERE id = target.id;
  END IF;
  RETURN target.expired_at;
END
$fn$;

-- Trash: hidden immediately; restorable until purge. Retention is the longest applicable deadline (admin PRD 08
-- policy, same rule as purge_invitation): 30 days after trashing, and for live content 30 days after its expiry.
CREATE FUNCTION public.trash_invitation(target_invitation uuid, owner uuid, at timestamptz DEFAULT clock_timestamp())
RETURNS timestamptz
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  purge timestamptz;
BEGIN
  SELECT * INTO target FROM public.invitations WHERE id = target_invitation FOR UPDATE;
  IF NOT FOUND OR target.user_id IS DISTINCT FROM owner THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002';
  END IF;
  IF target.deleted_at IS NOT NULL OR target.status IN ('REVOKED', 'PURGED') THEN
    RAISE EXCEPTION 'Invitation cannot be moved to trash' USING ERRCODE = '23514';
  END IF;
  purge := greatest(coalesce(target.purge_at, '-infinity'), at + interval '30 days',
    coalesce(target.expired_at + interval '30 days', '-infinity'));
  UPDATE public.invitations SET deleted_at = at, purge_at = purge, is_published = false, updated_at = clock_timestamp()
    WHERE id = target.id;
  RETURN purge;
END
$fn$;

CREATE FUNCTION public.restore_invitation(target_invitation uuid, owner uuid, at timestamptz DEFAULT clock_timestamp())
RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
BEGIN
  SELECT * INTO target FROM public.invitations WHERE id = target_invitation FOR UPDATE;
  IF NOT FOUND OR target.user_id IS DISTINCT FROM owner THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002';
  END IF;
  IF target.deleted_at IS NULL OR target.status IN ('REVOKED', 'PURGED') OR target.purged_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation is not in trash' USING ERRCODE = '23514';
  END IF;
  -- Original expiry is kept; expired content keeps its own purge deadline, live content has none.
  UPDATE public.invitations SET deleted_at = NULL, is_published = false, updated_at = clock_timestamp(),
    purge_at = CASE WHEN status = 'EXPIRED' THEN coalesce(expired_at, activation_expired_at) + interval '30 days' END
    WHERE id = target.id;
END
$fn$;

REVOKE ALL ON FUNCTION public.is_reserved_slug(text), public.normalize_slug_base(text),
  public.publish_invitation(uuid, uuid, timestamptz, text), public.trash_invitation(uuid, uuid, timestamptz),
  public.restore_invitation(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
