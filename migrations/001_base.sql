-- Isekai World · esquema base.
-- Regla general: lo que no debe ocurrir nunca lo impide la base de datos,
-- no solo la aplicación (restricciones, claves foráneas, triggers y RLS).

-- ───────── Eventos y programación
CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  timezone text NOT NULL DEFAULT 'America/Caracas',
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  location text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','archived')),
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);
CREATE UNIQUE INDEX one_active_event ON events ((true)) WHERE status = 'active';

CREATE TABLE event_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  day date NOT NULL,
  UNIQUE (event_id, day)
);

CREATE TABLE scheduled_activations (
  event_id uuid NOT NULL REFERENCES events,
  module text NOT NULL CHECK (module IN ('sales','check_in','level_pass','raffle')),
  opens_at timestamptz NOT NULL,
  closes_at timestamptz NOT NULL,
  suspended boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, module),
  CHECK (closes_at > opens_at)
);

-- ───────── Personas. Cada fila es una copia de los datos dados en una venta;
-- la identidad estable del asistente es participant_profiles.
CREATE TABLE people (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name text NOT NULL,
  last_name text NOT NULL,
  document_type text NOT NULL CHECK (document_type IN ('V','E','P','M')),
  document_enc bytea NOT NULL,
  document_hash bytea NOT NULL,
  document_last text NOT NULL,
  phone_enc bytea NOT NULL,
  email text CHECK (email = lower(email)),
  guardian_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (document_type <> 'M' OR guardian_name IS NOT NULL)
);
CREATE INDEX people_document ON people (document_hash);
CREATE INDEX people_name ON people (lower(last_name), lower(first_name));

CREATE TABLE rank_levels (
  event_id uuid NOT NULL REFERENCES events,
  key text NOT NULL,
  position int NOT NULL,
  min_xp int NOT NULL CHECK (min_xp >= 0),
  PRIMARY KEY (event_id, key),
  UNIQUE (event_id, position) DEFERRABLE INITIALLY IMMEDIATE,
  UNIQUE (event_id, min_xp) DEFERRABLE INITIALLY IMMEDIATE
);

CREATE TABLE participant_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  document_hash bytea NOT NULL,
  display_name text NOT NULL,
  lp_code text NOT NULL UNIQUE,
  lp_token_hash bytea NOT NULL UNIQUE,
  lp_token_enc bytea NOT NULL,
  xp_total int NOT NULL DEFAULT 0 CHECK (xp_total >= 0),
  rank_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, document_hash),
  FOREIGN KEY (event_id, rank_key) REFERENCES rank_levels (event_id, key)
);

-- ───────── Identidad y permisos
CREATE TABLE roles (key text PRIMARY KEY, name text NOT NULL);
CREATE TABLE permissions (key text PRIMARY KEY, description text NOT NULL);
CREATE TABLE role_permissions (
  role_key text NOT NULL REFERENCES roles,
  permission_key text NOT NULL REFERENCES permissions,
  PRIMARY KEY (role_key, permission_key)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  password_hash text,
  totp_secret_enc bytea,
  totp_enabled boolean NOT NULL DEFAULT false,
  totp_last_step bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','blocked')),
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT totp_enabled OR totp_secret_enc IS NOT NULL)
);
CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users,
  role_key text NOT NULL REFERENCES roles,
  event_id uuid REFERENCES events,
  UNIQUE NULLS NOT DISTINCT (user_id, role_key, event_id)
);
-- Excepciones por persona: suman (allowed) o quitan (NOT allowed) un permiso
CREATE TABLE user_permissions (
  user_id uuid NOT NULL REFERENCES users,
  permission_key text NOT NULL REFERENCES permissions,
  event_id uuid REFERENCES events,
  allowed boolean NOT NULL,
  UNIQUE NULLS NOT DISTINCT (user_id, permission_key, event_id)
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL UNIQUE,
  user_id uuid REFERENCES users,
  profile_id uuid REFERENCES participant_profiles,
  -- Una sesión de participante ve solo los boletos que demostró tener:
  entitlement_id uuid,                                 -- entró con el enlace de ese boleto
  email text,                                          -- o verificó este correo
  ip text,
  user_agent text,
  mfa_at timestamptz,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (num_nonnulls(user_id, profile_id) = 1),
  CHECK (profile_id IS NULL OR num_nonnulls(entitlement_id, email) = 1)
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;

-- Enlaces de invitación y códigos de acceso, siempre de un solo uso
CREATE TABLE one_time_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('invite','participant_code')),
  token_hash bytea NOT NULL,
  user_id uuid REFERENCES users,
  profile_id uuid REFERENCES participant_profiles,
  email text,
  attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX one_time_lookup ON one_time_tokens (kind, token_hash);
CREATE INDEX one_time_profile ON one_time_tokens (profile_id, created_at);

-- ───────── Establecimientos. Gremios, patrocinadores, mercaderes y taquilla
-- comparten tabla: solo cambian la categoría y los permisos encendidos.
CREATE TABLE shops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('gremio','gran_gremio','mercader','patrocinador','taquilla')),
  can_sell boolean NOT NULL DEFAULT false,
  can_grant_xp boolean NOT NULL DEFAULT false,
  ticket_quota int CHECK (ticket_quota >= 0),
  sold_count int NOT NULL DEFAULT 0 CHECK (sold_count >= 0),
  commission_usd numeric(10,2) NOT NULL DEFAULT 0 CHECK (commission_usd >= 0),
  active_from timestamptz,
  active_to timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, name),
  UNIQUE (event_id, id),
  CHECK (ticket_quota IS NULL OR sold_count <= ticket_quota),
  CHECK (active_to IS NULL OR active_from IS NULL OR active_to > active_from)
);
CREATE TABLE shop_members (
  shop_id uuid NOT NULL REFERENCES shops,
  user_id uuid NOT NULL REFERENCES users,
  PRIMARY KEY (shop_id, user_id)
);
CREATE TABLE staff_assignments (
  user_id uuid NOT NULL REFERENCES users,
  event_day_id uuid NOT NULL REFERENCES event_days,
  gate text NOT NULL DEFAULT 'Puerta 1',
  PRIMARY KEY (user_id, event_day_id)
);

-- ───────── Boletería
CREATE TABLE ticket_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  key text NOT NULL,
  name text NOT NULL,
  price_usd numeric(10,2) CHECK (price_usd > 0),       -- NULL: sin precio, no se vende
  access_mode text NOT NULL CHECK (access_mode IN ('all_days','single_day')),
  quota int CHECK (quota > 0),
  raffle_eligible boolean NOT NULL DEFAULT false,
  perks text,
  sale_from timestamptz,
  sale_to timestamptz,
  active boolean NOT NULL DEFAULT true,
  sort int NOT NULL DEFAULT 0,
  UNIQUE (event_id, key),
  UNIQUE (event_id, id)
);
-- Fan Box = 2 × General 2 días. Sin filas aquí, el tipo da una entrada propia.
CREATE TABLE ticket_type_components (
  ticket_type_id uuid NOT NULL REFERENCES ticket_types,
  component_id uuid NOT NULL REFERENCES ticket_types,
  quantity int NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  PRIMARY KEY (ticket_type_id, component_id),
  CHECK (ticket_type_id <> component_id)
);
CREATE TABLE ticket_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  ticket_type_id uuid NOT NULL,
  name text NOT NULL,
  quantity int NOT NULL CHECK (quantity BETWEEN 1 AND 20000),
  valid_from timestamptz,
  valid_to timestamptz,
  created_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, ticket_type_id) REFERENCES ticket_types (event_id, id),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to > valid_from)
);

CREATE TABLE payment_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  key text NOT NULL,
  label text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  currency text NOT NULL CHECK (currency IN ('USD','VES')),
  details_enc bytea,                                   -- datos de la cuenta, cifrados
  instructions text,
  surcharge_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (surcharge_pct BETWEEN 0 AND 100),
  min_usd numeric(10,2) NOT NULL DEFAULT 0,
  needs_reference boolean NOT NULL DEFAULT true,
  needs_receipt boolean NOT NULL DEFAULT true,
  sort int NOT NULL DEFAULT 0,
  UNIQUE (event_id, key)
);
CREATE TABLE exchange_rates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES events,
  bs_per_usd numeric(14,4) NOT NULL CHECK (bs_per_usd > 0),
  set_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  op_code text NOT NULL UNIQUE,
  shop_id uuid NOT NULL,
  seller_id uuid NOT NULL REFERENCES users,
  buyer_id uuid NOT NULL REFERENCES people,
  ticket_type_id uuid NOT NULL,
  price_usd numeric(10,2) NOT NULL CHECK (price_usd > 0),
  commission_usd numeric(10,2) NOT NULL DEFAULT 0,
  idempotency_key uuid NOT NULL,
  request_hash bytea NOT NULL,
  privacy_accepted_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','voided')),
  voided_at timestamptz,
  voided_by uuid REFERENCES users,
  void_reason text,
  created_at timestamptz NOT NULL,
  UNIQUE (seller_id, idempotency_key),
  FOREIGN KEY (event_id, shop_id) REFERENCES shops (event_id, id),
  FOREIGN KEY (event_id, ticket_type_id) REFERENCES ticket_types (event_id, id),
  CHECK ((status = 'voided') = (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL))
);
CREATE INDEX sales_shop ON sales (shop_id, created_at DESC);
CREATE INDEX sales_event ON sales (event_id, created_at DESC);

CREATE TABLE payment_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  shop_id uuid NOT NULL REFERENCES shops,
  uploaded_by uuid NOT NULL REFERENCES users,
  storage_key text NOT NULL UNIQUE,
  sha256 bytea NOT NULL,
  bytes int NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX receipts_sha ON payment_receipts (sha256);

CREATE TABLE payments (
  sale_id uuid PRIMARY KEY REFERENCES sales,
  shop_id uuid NOT NULL REFERENCES shops,
  method_key text NOT NULL,
  method_label text NOT NULL,
  amount_usd numeric(10,2) NOT NULL CHECK (amount_usd > 0),
  bs_per_usd numeric(14,4),
  amount_bs numeric(16,2),
  reference text,
  receipt_id uuid UNIQUE REFERENCES payment_receipts,  -- un comprobante, una venta
  warnings text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported','verified','rejected')),
  reviewed_by uuid REFERENCES users,
  reviewed_at timestamptz
);
CREATE INDEX payments_reference ON payments (method_key, reference);

CREATE TABLE tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  batch_id uuid NOT NULL REFERENCES ticket_batches,
  ticket_type_id uuid NOT NULL REFERENCES ticket_types,
  code text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','sold','disabled','void')),
  sale_id uuid UNIQUE REFERENCES sales,
  CHECK ((status IN ('sold','void')) = (sale_id IS NOT NULL))
);
CREATE INDEX tickets_available ON tickets (ticket_type_id, batch_id) WHERE status = 'available';
CREATE INDEX tickets_batch ON tickets (batch_id, status);

-- El derecho de acceso de UNA persona. El QR pertenece a esta fila.
CREATE TABLE ticket_entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  ticket_id uuid NOT NULL REFERENCES tickets,
  sale_id uuid NOT NULL REFERENCES sales,
  seq int NOT NULL,
  ticket_type_id uuid NOT NULL REFERENCES ticket_types,
  person_id uuid NOT NULL REFERENCES people,
  profile_id uuid NOT NULL REFERENCES participant_profiles,
  code text NOT NULL UNIQUE,
  token_hash bytea NOT NULL UNIQUE,
  token_enc bytea NOT NULL,
  portal_hash bytea NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','revoked')),
  status_reason text,
  created_at timestamptz NOT NULL,
  UNIQUE (ticket_id, seq)
);
CREATE INDEX entitlements_sale ON ticket_entitlements (sale_id);
CREATE INDEX entitlements_profile ON ticket_entitlements (profile_id);

CREATE TABLE entitlement_days (
  entitlement_id uuid NOT NULL REFERENCES ticket_entitlements,
  event_day_id uuid NOT NULL REFERENCES event_days,
  PRIMARY KEY (entitlement_id, event_day_id)
);
CREATE TABLE ticket_assignments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entitlement_id uuid NOT NULL REFERENCES ticket_entitlements,
  person_id uuid NOT NULL REFERENCES people,
  assigned_by uuid NOT NULL REFERENCES users,
  reason text NOT NULL,
  created_at timestamptz NOT NULL
);

-- ───────── Check-in
CREATE TABLE check_ins (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entitlement_id uuid NOT NULL,
  event_day_id uuid NOT NULL,
  staff_id uuid NOT NULL REFERENCES users,
  session_id uuid NOT NULL REFERENCES sessions,
  gate text NOT NULL,
  created_at timestamptz NOT NULL,
  -- Un solo ingreso por entrada y día…
  UNIQUE (entitlement_id, event_day_id),
  -- …y únicamente en un día incluido en el boleto
  FOREIGN KEY (entitlement_id, event_day_id) REFERENCES entitlement_days
);
CREATE INDEX check_ins_staff ON check_ins (staff_id, created_at DESC);
CREATE TABLE scan_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES events,
  entitlement_id uuid REFERENCES ticket_entitlements,
  staff_id uuid NOT NULL REFERENCES users,
  session_id uuid NOT NULL REFERENCES sessions,
  action text NOT NULL CHECK (action IN ('scan','confirm')),
  result text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX scan_attempts_staff ON scan_attempts (staff_id, created_at DESC);

-- ───────── Level Pass
CREATE TABLE missions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  conditions text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'general',
  image_url text,
  xp int CHECK (xp BETWEEN 1 AND 10000),
  opens_at timestamptz,
  closes_at timestamptz,
  max_participants int CHECK (max_participants > 0),
  max_per_person int NOT NULL DEFAULT 1 CHECK (max_per_person BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','active','inactive','rejected')),
  proposed_by_shop uuid REFERENCES shops,
  created_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'active' OR xp IS NOT NULL),
  CHECK (closes_at IS NULL OR opens_at IS NULL OR closes_at > opens_at)
);
CREATE TABLE mission_shops (
  mission_id uuid NOT NULL REFERENCES missions,
  shop_id uuid NOT NULL REFERENCES shops,
  PRIMARY KEY (mission_id, shop_id)
);
CREATE TABLE mission_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mission_id uuid NOT NULL REFERENCES missions,
  profile_id uuid NOT NULL REFERENCES participant_profiles,
  shop_id uuid NOT NULL REFERENCES shops,
  user_id uuid NOT NULL REFERENCES users,
  request_id uuid NOT NULL UNIQUE,
  execution_no int NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (mission_id, profile_id, execution_no)
);
CREATE TABLE experience_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  profile_id uuid NOT NULL REFERENCES participant_profiles,
  shop_id uuid REFERENCES shops,
  user_id uuid NOT NULL REFERENCES users,
  kind text NOT NULL CHECK (kind IN ('award','reversal')),
  xp int NOT NULL CHECK (xp <> 0),
  completion_id uuid UNIQUE REFERENCES mission_completions,
  reverses_id uuid UNIQUE REFERENCES experience_transactions,
  reason text,
  created_at timestamptz NOT NULL,
  CHECK (kind <> 'award' OR (xp > 0 AND completion_id IS NOT NULL)),
  CHECK (kind <> 'reversal' OR (xp < 0 AND reverses_id IS NOT NULL AND reason IS NOT NULL))
);
CREATE INDEX xp_profile ON experience_transactions (profile_id, created_at DESC);
CREATE INDEX xp_shop ON experience_transactions (shop_id, created_at DESC);
CREATE TABLE rank_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id uuid NOT NULL REFERENCES participant_profiles,
  from_rank text NOT NULL,
  to_rank text NOT NULL,
  xp_total int NOT NULL,
  created_at timestamptz NOT NULL
);

-- ───────── Sorteo: la lista se congela y el resultado se puede verificar
CREATE TABLE raffles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events,
  name text NOT NULL,
  prize text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','frozen','drawn')),
  seed_commit bytea,
  seed_enc bytea,
  list_hash bytea,
  frozen_at timestamptz,
  frozen_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'draft' OR (seed_commit IS NOT NULL AND list_hash IS NOT NULL AND frozen_at IS NOT NULL))
);
CREATE TABLE raffle_entries (
  raffle_id uuid NOT NULL REFERENCES raffles,
  position int NOT NULL,
  profile_id uuid NOT NULL REFERENCES participant_profiles,
  reason text NOT NULL,
  PRIMARY KEY (raffle_id, position),
  UNIQUE (raffle_id, profile_id)
);
CREATE TABLE raffle_results (
  raffle_id uuid PRIMARY KEY REFERENCES raffles,
  position int NOT NULL,
  seed_hex text NOT NULL,
  drawn_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (raffle_id, position) REFERENCES raffle_entries
);
CREATE TABLE raffle_deliveries (
  raffle_id uuid PRIMARY KEY REFERENCES raffle_results,
  notes text NOT NULL,
  delivered_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL
);

-- ───────── Auditoría y avisos
CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid REFERENCES events,
  user_id uuid REFERENCES users,
  session_id uuid,
  shop_id uuid,
  action text NOT NULL,
  entity text,
  entity_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  suspicious boolean NOT NULL DEFAULT false,
  ip text,
  created_at timestamptz NOT NULL
);
CREATE INDEX audit_recent ON audit_logs (created_at DESC);
CREATE INDEX audit_entity ON audit_logs (entity, entity_id);

CREATE TABLE notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  recipient text NOT NULL,
  payload_enc bytea NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX notifications_pending ON notifications (next_attempt_at) WHERE status = 'pending';
