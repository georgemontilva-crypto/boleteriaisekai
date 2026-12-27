INSERT INTO roles VALUES
  ('super_admin','Super administrador'),('gremio','Gremio'),('gran_gremio','Gran Gremio'),
  ('mercader','Mercader'),('patrocinador','Patrocinador'),('staff','Staff de check-in');
INSERT INTO permissions VALUES
  ('users.manage','Crear, bloquear y asignar permisos a usuarios'),
  ('shops.manage','Crear y configurar tiendas y patrocinadores'),
  ('events.manage','Crear eventos y cambiar fechas y módulos'),
  ('tickets.manage','Generar lotes, tipos y precios de boletos'),
  ('payments.manage','Cambiar cuentas de cobro y tasa'),
  ('payments.review','Verificar pagos'),
  ('sales.create','Vender boletos'),
  ('sales.read','Ver las ventas de su tienda'),
  ('sales.read_all','Ver todas las ventas'),
  ('sales.correct','Anular ventas y corregir entradas'),
  ('checkin.scan','Validar entradas y confirmar ingresos'),
  ('checkin.read_all','Ver todos los ingresos'),
  ('missions.read','Ver las misiones de su establecimiento'),
  ('missions.propose','Proponer misiones'),
  ('missions.manage','Aprobar misiones, XP y rangos'),
  ('xp.award','Otorgar XP por misiones'),
  ('xp.correct','Revertir XP'),
  ('raffle.manage','Administrar el sorteo'),
  ('reports.read','Ver y exportar reportes'),
  ('reports.personal_data','Exportar cédulas y teléfonos completos'),
  ('audit.read','Consultar la auditoría');
INSERT INTO role_permissions SELECT 'super_admin', key FROM permissions;
INSERT INTO role_permissions SELECT r, p FROM unnest(ARRAY['gremio','gran_gremio']) r,
  unnest(ARRAY['sales.create','sales.read','missions.read','missions.propose','xp.award']) p;
INSERT INTO role_permissions SELECT r, p FROM unnest(ARRAY['mercader','patrocinador']) r,
  unnest(ARRAY['missions.read','missions.propose','xp.award']) p;
INSERT INTO role_permissions VALUES ('staff','checkin.scan');
