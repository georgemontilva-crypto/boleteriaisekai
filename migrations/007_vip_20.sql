-- La zona VIP tiene 20 lugares: 20 VIP de 2 días y el de 1 día fuera de venta.
-- El tipo «VIP 1 día» no se borra: se puede volver a activar desde el panel.
-- Si ya hubiera más de 20 generados o alguno de 1 día emitido, se detiene sin tocar nada.
DO $$
DECLARE ev uuid; n int;
BEGIN
  SELECT id INTO ev FROM events WHERE slug = 'isekai-world-2027';
  IF ev IS NULL THEN RETURN; END IF;   -- instalación nueva: lo pone src/setup.ts
  SELECT count(*) INTO n FROM tickets k JOIN ticket_types t ON t.id = k.ticket_type_id WHERE t.event_id = ev AND t.key = 'vip_2' AND k.status IN ('available','held','sold');
  IF n > 20 THEN RAISE EXCEPTION 'Ya hay % VIP de 2 días generados: no se puede bajar el cupo a 20', n; END IF;
  SELECT count(*) INTO n FROM tickets k JOIN ticket_types t ON t.id = k.ticket_type_id WHERE t.event_id = ev AND t.key = 'vip_1' AND k.status IN ('held','sold','void');
  IF n > 0 THEN RAISE EXCEPTION 'Ya hay % VIP de 1 día usados: no se puede quitar de la venta', n; END IF;
  UPDATE ticket_types SET quota = 20 WHERE event_id = ev AND key = 'vip_2';
  UPDATE ticket_types SET active = false WHERE event_id = ev AND key = 'vip_1';
  INSERT INTO audit_logs (event_id, action, entity, entity_id, detail, created_at)
    SELECT ev, 'ticket_type.updated', 'ticket_type', id, jsonb_build_object('source', 'actualización 007', 'quota', quota, 'active', active), now()
    FROM ticket_types WHERE event_id = ev AND key IN ('vip_1', 'vip_2');
END $$;
