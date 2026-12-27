-- Stands pagados en la web de Isekai World. La web solo informa: el acceso lo aprueba un administrador aquí.
CREATE TABLE stand_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  source_id int NOT NULL,                      -- número de la reserva en la web
  stand text NOT NULL,
  plan text NOT NULL CHECK (plan IN ('mercader','gremio','gran_gremio')),
  business text NOT NULL,
  contact text NOT NULL,
  email text CHECK (email = lower(email)),
  paid boolean NOT NULL,                       -- lo último que dijo la web
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','dismissed','cancelled')),
  shop_id uuid REFERENCES shops,
  user_id uuid REFERENCES users,
  approved_plan text,                          -- con lo que se aprobó: si la web cambia algo después, se avisa y no se aplica solo
  approved_email text,
  ignored text,                                -- el cambio que el administrador decidió no aplicar
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  decided_by uuid REFERENCES users,
  decided_at timestamptz,
  UNIQUE (event_id, source_id),
  CHECK (state <> 'approved' OR (shop_id IS NOT NULL AND user_id IS NOT NULL AND approved_plan IS NOT NULL AND approved_email IS NOT NULL))
);
CREATE TABLE integrations (
  key text PRIMARY KEY,
  last_ok_at timestamptz,
  last_error text,
  last_error_at timestamptz
);
