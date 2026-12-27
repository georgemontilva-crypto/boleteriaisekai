# Estado y pendientes

Actualizado: 27 de diciembre de 2026, versión 0.3.0 (Fase 3, backend).

## Casos de prueba de la especificación

| Caso | Estado |
|---|---|
| 1–2 Lote de 1.000 boletos con códigos únicos | Pasa |
| 3 Doble venta del mismo boleto | Pasa (60 ventas simultáneas de tres tiendas sobre 10 boletos) |
| 4 Venta sin permiso | Pasa |
| 5–7 Venta al comprador, a un tercero y relación comprador–asistente | Pasa |
| 8 Boleto digital con el diseño oficial | **Pendiente**: Fase 4, falta el arte |
| 9–11 Escaneo válido, ingreso y segundo intento rechazado | Pasa |
| 12–13 Boleto de dos días y boleto en día equivocado | Pasa |
| 14 Fan Box con entradas independientes | Pasa |
| 15 Manipulación desde el navegador | Pasa en la API |
| 16 XP duplicada | Pasa |
| 17 Datos de otra tienda | Pasa |
| 18 Cambio de fechas sin permiso | Pasa |
| 19–20 Teléfonos y conexión inestable | **Pendiente**: necesitan las pantallas (Fase 4) |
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

- Correos con Resend: se probó la cola y los reintentos, no un envío real.
- Comprobantes en S3: se probó contra un servidor simulado, no contra un proveedor.
- `Dockerfile`: no se pudo construir la imagen en el entorno de desarrollo. Los mismos pasos (instalar, compilar, migrar y arrancar) sí se probaron fuera de Docker.

## No construido todavía

- Todas las pantallas, el boleto con diseño, el PDF y el editor de plantillas (Fase 4)
- Venta por la web al público (Fase 4). La regla ya está decidida: el QR sale solo después de verificar el pago
- Reportes en Excel y PDF; hoy salen en CSV (Fase 4)
- Fila virtual, revisión externa de seguridad (Fase 5)
- Traer los datos de `isekai-store` y cerrar la venta allí (Fase 7)
- Validar sin internet: se dejó fuera a propósito hasta que la validación en línea esté probada

## Decisiones que faltan

- Si las tiendas pueden cobrar en efectivo. El método existe, pero viene **desactivado**
- Precio de VIP 1 día y de Fan Box. Sin precio, el sistema no los vende
- Arte oficial del boleto
- Si ya se vendieron boletos en `isekai-store`
- Fecha real de apertura de la venta, aforo del recinto y dirección web de la plataforma
