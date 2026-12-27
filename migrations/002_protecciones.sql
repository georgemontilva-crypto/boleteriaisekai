-- Historiales que solo admiten agregar filas: ni siquiera el dueño de la base
-- puede editarlos o borrarlos sin quitar antes el trigger.
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La tabla % es un historial y no se puede modificar', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['audit_logs','check_ins','scan_attempts','ticket_assignments','mission_completions',
    'experience_transactions','rank_history','exchange_rates','raffle_entries','raffle_results','raffle_deliveries'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t || '_no_truncate', t);
  END LOOP;
END $$;

-- Una venta confirmada solo puede anularse; un pago solo puede revisarse.
CREATE FUNCTION protect_sale() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una venta no se borra' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF OLD.status = 'voided' THEN RAISE EXCEPTION 'La venta ya fue anulada' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status','voided_at','voided_by','void_reason'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','voided_at','voided_by','void_reason']) THEN
    RAISE EXCEPTION 'Una venta confirmada no se edita' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_protect BEFORE UPDATE OR DELETE ON sales FOR EACH ROW EXECUTE FUNCTION protect_sale();

CREATE FUNCTION protect_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un pago no se borra' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status','reviewed_by','reviewed_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','reviewed_by','reviewed_at']) THEN
    RAISE EXCEPTION 'Los datos de un pago no se editan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_protect BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION protect_payment();

-- Aislamiento por tienda dentro de la base (RLS). La aplicación fija en cada
-- transacción app.scope y app.shops; sin ellos no se ve ninguna fila.
CREATE FUNCTION app_can_see(shop uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.scope', true), '') = 'all'
      OR shop = ANY (string_to_array(nullif(current_setting('app.shops', true), ''), ',')::uuid[])
$$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales','payments','payment_receipts','mission_completions','experience_transactions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY shop_isolation ON %I USING (app_can_see(shop_id)) WITH CHECK (app_can_see(shop_id))', t);
  END LOOP;
END $$;
