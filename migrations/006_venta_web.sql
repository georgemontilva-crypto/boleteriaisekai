-- Venta en la web: cualquiera compra desde su teléfono y paga por su cuenta.
-- El pedido aparta los boletos; el QR nace solo cuando administración confirma el pago.
ALTER TABLE shops ADD COLUMN web boolean NOT NULL DEFAULT false;   -- la tienda propia de la web: nadie vende a mano desde ella
ALTER TABLE shops ADD CHECK (NOT web OR NOT can_sell);
CREATE UNIQUE INDEX one_web_shop ON shops (event_id) WHERE web;
INSERT INTO shops (event_id, name, category, web) SELECT id, 'Venta en la web', 'taquilla', true FROM events ON CONFLICT DO NOTHING;

CREATE TABLE web_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  shop_id uuid NOT NULL REFERENCES shops,
  op_code text NOT NULL UNIQUE,
  token_hash bytea NOT NULL UNIQUE,            -- enlace del comprador para ver cómo va su pedido
  ticket_type_id uuid NOT NULL REFERENCES ticket_types,
  quantity int NOT NULL CHECK (quantity BETWEEN 1 AND 6),
  day date,
  people_enc bytea NOT NULL,                   -- comprador y asistentes, cifrados hasta que haya venta
  buyer_name text NOT NULL,
  buyer_email text NOT NULL CHECK (buyer_email = lower(buyer_email)),
  buyer_hash bytea NOT NULL,
  method_key text NOT NULL,
  method_label text NOT NULL,
  price_usd numeric(10,2) NOT NULL CHECK (price_usd > 0),   -- de un boleto, sin recargo
  unit_usd numeric(10,2) NOT NULL CHECK (unit_usd > 0),     -- de un boleto, con el recargo del método
  unit_bs numeric(16,2),
  bs_per_usd numeric(14,4),
  reference text,
  receipt_key text UNIQUE,
  receipt_sha bytea,
  receipt_bytes int,
  warnings text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  idempotency_key uuid NOT NULL UNIQUE,
  request_hash bytea NOT NULL,
  privacy_accepted_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  decided_by uuid REFERENCES users,
  decided_at timestamptz,
  reason text,
  CHECK (num_nonnulls(receipt_key, receipt_sha, receipt_bytes) IN (0, 3)),
  CHECK ((status = 'pending') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (status <> 'rejected' OR reason IS NOT NULL)
);
CREATE INDEX web_orders_list ON web_orders (event_id, status, created_at);
CREATE INDEX web_orders_buyer ON web_orders (buyer_hash) WHERE status = 'pending';
CREATE INDEX web_orders_mail ON web_orders (buyer_email) WHERE status = 'pending';
CREATE INDEX web_orders_reference ON web_orders (method_key, reference);
CREATE INDEX web_orders_sha ON web_orders (receipt_sha);
ALTER TABLE web_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY shop_isolation ON web_orders USING (app_can_see(shop_id)) WITH CHECK (app_can_see(shop_id));

-- Un pedido se decide una sola vez y sus datos no se editan
CREATE FUNCTION protect_web_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un pedido no se borra' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'El pedido ya se decidió' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','reason']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','reason']) THEN
    RAISE EXCEPTION 'Los datos de un pedido no se editan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER web_orders_protect BEFORE UPDATE OR DELETE ON web_orders FOR EACH ROW EXECUTE FUNCTION protect_web_order();

-- «held»: apartado por un pedido que espera revisión. Ninguna tienda puede venderlo entretanto.
ALTER TABLE tickets DROP CONSTRAINT tickets_status_check;
ALTER TABLE tickets ADD CONSTRAINT tickets_status_check CHECK (status IN ('available','held','sold','disabled','void'));
ALTER TABLE tickets ADD COLUMN web_order_id uuid REFERENCES web_orders;
ALTER TABLE tickets ADD CHECK (status <> 'held' OR web_order_id IS NOT NULL);
CREATE INDEX tickets_web_order ON tickets (web_order_id) WHERE web_order_id IS NOT NULL;
ALTER TABLE sales ADD COLUMN web_order_id uuid REFERENCES web_orders;
CREATE INDEX sales_web_order ON sales (web_order_id) WHERE web_order_id IS NOT NULL;
