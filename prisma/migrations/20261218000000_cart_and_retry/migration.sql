BEGIN;
SET LOCAL search_path = public;

-- Payment Recovery & Shopping Cart PRD v1.1 (single-item checkout, one database: see docs/user-backend.md "Keranjang").
-- Additive only: two new customer tables and one append-only link table. Orders, their guard trigger and
-- create_order are unchanged (order snapshots stay immutable, so the links live beside the order, not in it).
-- Rollback: DROP TABLE public.order_origins, public.cart_items, public.carts;

-- Cart: one per customer, kept across logins. An item is a template + bundle the customer may buy later. It creates
-- no order, payment, invitation or version reservation; prices shown for it are estimates recomputed at checkout.
-- revision increases on every change, so a purchase removes the item only if it was not edited during checkout.
CREATE TABLE public.carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id uuid NOT NULL REFERENCES public.carts(id) ON DELETE CASCADE,
  -- A template or bundle deleted by an admin takes the cart line with it; an unpublished or inactive one stays and
  -- is shown as unavailable.
  template_id uuid NOT NULL REFERENCES public.templates(id) ON DELETE CASCADE,
  bundle_id uuid NOT NULL REFERENCES public.bundles(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cart_items_offer_key UNIQUE (cart_id, template_id, bundle_id)
);
CREATE INDEX cart_items_cart_id_created_at_idx ON public.cart_items (cart_id, created_at);

-- Where an order came from: a cart line (removed after a verified payment if its revision still matches) and/or the
-- closed order it restarts ("Bayar ulang"). UNIQUE(retry_of_order_id): an order is restarted at most once, so
-- parallel retries cannot create two payable orders (the loser gets 23505 and is answered with the winner).
-- No FK on cart_item_id: the line may be deleted while the order lives on (orders are financial history).
CREATE TABLE public.order_origins (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE RESTRICT,
  retry_of_order_id uuid UNIQUE REFERENCES public.orders(id) ON DELETE RESTRICT,
  cart_item_id uuid,
  cart_item_revision integer CHECK (cart_item_revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_origins_not_self CHECK (retry_of_order_id IS DISTINCT FROM order_id),
  CONSTRAINT order_origins_cart_pair CHECK ((cart_item_id IS NULL) = (cart_item_revision IS NULL)),
  CONSTRAINT order_origins_has_source CHECK (retry_of_order_id IS NOT NULL OR cart_item_id IS NOT NULL)
);

CREATE FUNCTION public.guard_order_origin() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  RAISE EXCEPTION 'Order origins are append-only' USING ERRCODE = '23514';
END
$fn$;
CREATE TRIGGER guard_order_origin BEFORE UPDATE OR DELETE ON public.order_origins
  FOR EACH ROW EXECUTE FUNCTION public.guard_order_origin();

-- Server-only, like the other customer tables (deny by default).
DO $security$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['carts', 'cart_items', 'order_origins'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', relation_name);
  END LOOP;
END
$security$;
REVOKE ALL ON FUNCTION public.guard_order_origin() FROM PUBLIC, anon, authenticated;

COMMIT;
