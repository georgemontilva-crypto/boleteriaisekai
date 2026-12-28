# Estado y pendientes

Actualizado: 27 de diciembre de 2026, versión 0.5.0. **Montada en Railway** con la base vacía: falta el administrador, el correo y el ensayo. No está abierta a ventas.

## Casos de prueba de la especificación

| Caso | Estado |
|---|---|
| 1–2 Lote de 1.000 boletos con códigos únicos | Pasa |
| 3 Doble venta del mismo boleto | Pasa (60 ventas simultáneas de tres tiendas sobre 10 boletos) |
| 4 Venta sin permiso | Pasa |
| 5–7 Venta al comprador, a un tercero y relación comprador–asistente | Pasa |
| 8 Boleto digital con el diseño oficial | Funciona con cualquier arte, en pantalla y PDF. **Falta el arte oficial**; mientras, usa uno provisional |
| 9–11 Escaneo válido, ingreso y segundo intento rechazado | Pasa |
| 12–13 Boleto de dos días y boleto en día equivocado | Pasa |
| 14 Fan Box con entradas independientes | Pasa |
| 15 Manipulación desde el navegador | Pasa |
| 16 XP duplicada | Pasa |
| 17 Datos de otra tienda | Pasa |
| 18 Cambio de fechas sin permiso | Pasa |
| 19 Teléfonos | Pasa en Chrome con tamaño de teléfono y cámara simulada. **Falta probar en iPhone y Android físicos** |
| 20 Conexión inestable | Pasa: cortes de señal al vender, confirmar el ingreso y abrir el boleto |
| 21 Auditoría | Pasa |
| 22 Escaneos simultáneos | Pasa (30 a la vez, un ingreso) |

## Carga medida

Un solo proceso, dos núcleos compartidos con PostgreSQL y con el generador de carga. Sin errores en ninguna medición.

| Operación | A la vez | Por segundo | Tiempo típico | 97,5 % por debajo de |
|---|---|---|---|---|
| Consultar el evento | 200 | 1.543 | 110 ms | 221 ms |
| Leer un QR en la puerta | 40 | 337 | 116 ms | 154 ms |
| Leer un QR en la puerta | 200 | 345 | 578 ms | 719 ms |
| Vender un boleto | 40 | 99 | — | — |

Esto **no** demuestra las 5.000 personas simultáneas. Esa prueba se hace en la Fase 7, en el servidor definitivo y con varias copias.

## Construido, pero no probado contra el servicio real

- Cámara, linterna, compartir e instalación en teléfonos físicos, sobre todo iPhone.
- Correos con Resend: se probó la cola y los reintentos, no un envío real.
- Comprobantes: el almacén real de Railway guarda y devuelve un archivo de prueba en cada despliegue. Falta una venta completa con foto.
- `.railway/railway.ts`: los servicios se crearon con esta misma configuración, pero desde el conector de Railway, no con `railway config apply`.

La imagen de producción sí está comprobada: GitHub la construye, la arranca con PostgreSQL 18 y verifica que migra, espera a la base y responde.

- Conexión con los stands de `isekai-store`: funciona en producción desde el 27 de diciembre de 2026. Falta aprobar la primera tienda real.

## Venta en la web al público

Construida y probada con PostgreSQL y Chrome reales (`test/web.test.ts`, `test/navegador-web.test.ts`): `/comprar`, `/pedido` y el panel «Pedidos de la web». Falta:

- Una compra real de punta a punta, con foto desde un teléfono y correo recibido.
- Binance Pay se confirma a mano. La web anterior verificaba solo el número de transacción; esa conexión no se trajo.
- Cashea no se ofrece al público: no tiene una cuenta que mostrar ni conexión automática.

## No construido todavía


- Crear otra edición del evento desde el panel: la API lo permite, falta la pantalla
- Fila virtual, revisión externa de seguridad (Fase 5)
- Traer los datos de `isekai-store` (Fase 7). La venta allí se cierra al publicar el botón que trae a `/comprar`
- Validar sin internet: se dejó fuera a propósito hasta que la validación en línea esté probada

## Decisiones que faltan

- Si las tiendas pueden cobrar en efectivo. El método existe, pero viene **desactivado**
- Precio de Fan Box. Sin precio, el sistema no lo vende
- VIP: 20 de 2 días, los lugares de la zona VIP. «VIP 1 día» existe pero está apagado (actualización 007)
- Arte oficial del boleto
- Texto legal del aviso de privacidad: el actual es un borrador que describe lo que hace el sistema y debe revisarlo un abogado
- Si ya se vendieron boletos en `isekai-store`
- Fecha real de apertura de la venta, aforo del recinto y dirección web de la plataforma
