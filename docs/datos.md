# Modelo de datos

| Grupo | Tablas | Para qué |
|---|---|---|
| Evento | `events`, `event_days`, `scheduled_activations` | Edición, días y ventanas de venta, check-in, Level Pass y sorteo |
| Personas | `people`, `participant_profiles` | Datos tal como se dieron en cada venta, y perfil único por cédula y evento |
| Acceso | `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `user_permissions`, `sessions`, `one_time_tokens` | Equipo, permisos y excepciones por persona, sesiones, invitaciones y códigos |
| Establecimientos | `shops`, `shop_members`, `staff_assignments` | Tiendas y patrocinadores, quién trabaja en cada uno, y qué días y puerta tiene el staff |
| Boletos | `ticket_types`, `ticket_type_components`, `ticket_batches`, `tickets`, `ticket_templates` | Tipos, contenido del Fan Box, lotes, unidades vendibles y diseño |
| Entradas | `ticket_entitlements`, `entitlement_days`, `ticket_assignments` | Derecho de acceso con su QR, días incluidos e historial de titulares |
| Venta | `sales`, `payments`, `payment_receipts`, `payment_methods`, `exchange_rates` | Venta, pago, comprobante, cuentas de cobro y tasa |
| Puerta | `check_ins`, `scan_attempts` | Ingresos (uno por entrada y día) y todas las lecturas |
| Level Pass | `missions`, `mission_shops`, `mission_completions`, `experience_transactions`, `rank_levels`, `rank_history` | Misiones, XP y rangos |
| Sorteo | `raffles`, `raffle_entries`, `raffle_results`, `raffle_deliveries` | Lista congelada, resultado y entrega |
| Registro | `audit_logs`, `notifications` | Auditoría y correos pendientes |

## Qué se guarda cifrado

Cédula, teléfono, códigos QR, cuentas de cobro, segundo factor, contenido de los correos y fotos de comprobantes. Para buscar por cédula se guarda una huella con clave, no el número. De las contraseñas y las sesiones solo se guarda la huella.

El nombre y el correo quedan legibles para poder buscarlos. Están protegidos por los permisos y por el cifrado de disco del proveedor.
