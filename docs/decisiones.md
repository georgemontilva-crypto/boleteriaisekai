# Decisiones técnicas

## Cambios respecto al plan de la Fase 1

| Plan | Lo que se hizo | Motivo |
|---|---|---|
| Drizzle para la base de datos | SQL escrito a mano con consultas parametrizadas | Las protecciones importantes (seguridad por fila, disparadores, bloqueos) son SQL de todos modos: así hay una sola fuente de verdad |
| pg-boss para tareas de fondo | Una tabla `notifications` y un proceso `worker` | Solo hay una tarea, enviar correos, y así el correo se guarda en la misma operación que la venta |
| Tabla separada de patrocinadores | Son `shops` con categoría `patrocinador` | Comparten misiones, usuarios y permisos |

## Reglas del negocio

- **Fan Box** es un boleto con dos entradas General 2 días, cada una con su QR, su asistente y su validación.
- **Boleto de un día:** el día se elige al vender. Solo administración lo cambia, y queda registrado.
- **El QR nace al confirmar la venta.** La lista de un lote trae códigos de control, que no abren la puerta.
- **Dos códigos por persona:** `IW1.` abre la puerta y `LP1.` suma XP. Quien muestra su Level Pass en un stand no expone su entrada.
- **La XP exige haber ingresado al evento.**
- **Venta en tienda:** el boleto se entrega al subir el comprobante. Si administración rechaza el pago, la entrada se bloquea.
- **Una referencia o una foto repetida no impide vender:** se marca para revisión, porque puede ser un pago que cubre varios boletos.
- **Las correcciones no borran nada.** Anular una venta o revertir XP crea un registro nuevo con motivo.
- **Sorteo:** la lista de elegibles se congela junto con la huella de una semilla secreta. Al sortear se revela la semilla, y cualquiera puede recalcular el resultado.

## Concurrencia

- Dos ventas simultáneas toman boletos distintos (`FOR UPDATE SKIP LOCKED`).
- El ingreso lo decide una restricción única por entrada y día: entre dos teléfonos, solo uno puede registrarlo.
- Vender y otorgar XP llevan un identificador de petición. Un doble toque o un reintento devuelve el mismo resultado.
- Las fechas de apertura y cierre se comparan con la hora del servidor en cada operación. No dependen de una tarea programada.
