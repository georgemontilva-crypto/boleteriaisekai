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

## Producción

- **La web no conoce la conexión de dueño de la base.** Las migraciones las aplica el servicio de correos, que no es público, y la web espera a que terminen.
- **`/health` no consulta la base; `/ready`, sí.** Railway reinicia las copias que no responden. Si la base fallara un momento, reiniciarlas todas lo empeoraría.
- **En producción no se permite guardar comprobantes en el disco del servidor**, porque se borra en cada despliegue.
- **La configuración de Railway va en `.railway/railway.ts`.** Los servicios nuevos ya no aceptan `railway.json`.

## Conexión con la web de Isekai World

- **La boletería pregunta; la web contesta.** Así no se abre ninguna entrada nueva hacia el sistema que maneja boletos y dinero.
- **La web guarda solo una clave pública.** Quien entre a la web no obtiene nada con lo que hacerse pasar por la boletería.
- **Lo que dice la web no da acceso: crea una solicitud.** Si alguien altera la web e inventa un stand, administración lo ve antes de que pueda vender.
- **Los cupos y la comisión de cada plan están aquí**, no en la respuesta de la web.
- **Un cambio de plan o de correo se avisa y no se aplica solo.** Cambiar el correo sería una forma de quedarse con la tienda de otro.
- **Anular un stand sí bloquea su tienda sola**, salvo que sean más de tres en una hora: eso suele ser un fallo de la web.

## Concurrencia

- Dos ventas simultáneas toman boletos distintos (`FOR UPDATE SKIP LOCKED`).
- El ingreso lo decide una restricción única por entrada y día: entre dos teléfonos, solo uno puede registrarlo.
- Vender y otorgar XP llevan un identificador de petición. Un doble toque o un reintento devuelve el mismo resultado.
- Las fechas de apertura y cierre se comparan con la hora del servidor en cada operación. No dependen de una tarea programada.

## Aplicación web

- **La misma dirección sirve la aplicación y la API.** Así la sesión viaja en una sola cookie y no hace falta abrir permisos entre dominios.
- **En el acceso se elige «Tengo un boleto» o «Soy del equipo».** El diseño pedía solo el correo y decidía después. Eso habría permitido averiguar qué correos tienen cuenta.
- **Quien no dio correo entra con el QR de su boleto.** Quien tiene el QR ya puede entrar al evento, así que no gana nada nuevo. Emitir un QR nuevo cierra esa sesión.
- **El vendedor puede descargar el PDF durante dos horas.** Después, el boleto solo lo tiene el comprador.
- **La venta a medias se guarda en la pestaña.** Muchos teléfonos cierran el navegador al abrir la cámara. Se borra al terminar o al cerrar sesión.
- **Un corte de señal no duplica nada.** Venta, ingreso y XP repiten la misma petición con el mismo identificador.
- **El último pase del asistente queda en su teléfono**, para abrir el QR sin señal. Se borra al salir.
- **El QR recién leído se ignora hasta que sale de la cámara.** Sin esto, al confirmar un ingreso aparecía de inmediato «ya utilizada».
- **El arte en PDF se convierte en imagen en el navegador.** El servidor solo recibe imágenes y las vuelve a generar.
- **«Hoy» y todas las horas son las de Venezuela según el servidor**, aunque el teléfono tenga otra zona o la fecha mal puesta.

## Venta en la web

- **El pedido no es una venta.** Aparta los boletos (`held`) y guarda los datos cifrados. La venta, las entradas y los QR nacen al confirmar el pago, en una sola transacción.
- **Un pedido, un pago, hasta seis boletos.** Al aprobarlo se crea una venta por boleto, cada una con su copia del comprobante, para que anular o corregir una no toque las demás.
- **Los apartados no vencen solos.** La persona ya dijo que pagó: soltar su boleto sin mirar el banco sería peor que esperar. Administración aprueba o rechaza.
- **Solo métodos con cuenta cargada y con referencia o foto.** Así el efectivo y Cashea quedan fuera de la web sin una lista aparte.
- **La foto viaja con el pedido.** No existe una subida suelta de archivos para quien no tiene sesión.
- **«Venta en la web» es una tienda sin vendedores.** Entra en los mismos reportes. La base impide venderle a mano, y admite un cupo si se le pone.
