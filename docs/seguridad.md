# Seguridad

Ningún sistema es imposible de vulnerar. Este documento dice qué protege la plataforma, cómo se comprobó y qué falta.

## Protecciones

- **Acceso cerrado por defecto.** Una ruta que no declara quién puede usarla impide que el servidor arranque. Una prueba recorre todas las rutas con cada rol.
- **Permisos en cada petición.** Quitar un permiso o bloquear a alguien surte efecto al instante.
- **Dos capas para las tiendas.** La API filtra por tienda, y la base de datos rechaza por su cuenta las filas ajenas.
- **Historiales que no se editan.** Auditoría, ingresos y XP no se pueden modificar ni borrar, ni siquiera desde la aplicación.
- **Segundo factor** obligatorio para el super administrador, que se vuelve a pedir en acciones delicadas.
- **Contraseñas** con Argon2id. Cinco fallos bloquean la cuenta, cada vez por más tiempo.
- **Sesiones** en cookies que el código de la página no puede leer, con sello contra peticiones de otros sitios.
- **Códigos QR** al azar de 256 bits. Quien copie la base sin las claves no puede fabricar entradas.
- **Comprobantes** reconstruidos como imagen nueva y cifrados. Nunca tienen una dirección pública.
- **Página cerrada a código ajeno.** El navegador solo ejecuta archivos de este dominio y nadie puede incrustar la aplicación en otra web.
- **Registros sin datos personales.** El servidor anota la ruta, pero no lo que se buscó, ni cookies, claves o correos.
- **Usuario limitado de base de datos.** La aplicación no puede cambiar la estructura ni sus propios permisos.
- **Conexión con la web de solo lectura y firmada.** Un stand pagado allá no entra hasta que se aprueba aquí, con segundo factor.

## Lo que debes cuidar

- `ENC_KEYS` y `HASH_KEY` van solo en las variables del servidor, con una copia en un gestor de contraseñas. **Si se pierden, los datos cifrados no se recuperan.**
- `MIGRATION_DATABASE_URL` no debe estar en el servicio que atiende al público.
- `CLIENT_IP_HEADER` debe ser una cabecera que el proxy reescriba siempre (en Railway, `x-real-ip`). Si se pone otro servicio delante, como Cloudflare, hay que cambiarla: si no, todos los visitantes compartirían una misma IP.
- Los días del evento, sube `RATE_LIMIT_PER_IP` si todo el recinto sale por una sola dirección.

## Límites conocidos

- Una captura de pantalla del QR sirve para entrar: pasa el primero que llega. Por eso la puerta muestra nombre y cédula, y hay que compararlos.
- Quien conozca el correo de un miembro del equipo puede bloquear su cuenta temporalmente fallando a propósito.
- El pase guardado en el teléfono del asistente lo puede ver quien use ese teléfono desbloqueado.
- Los límites por dirección IP se cuentan en cada copia del servidor. Los bloqueos por cuenta y por códigos desconocidos sí son globales.
- Quien administra el servidor y tiene las claves puede descifrar los datos.
- Falta la revisión externa de seguridad (Fase 5).

## Compra pública

- Cualquiera puede enviar un pedido, así que hay topes: 6 boletos por pedido, 3 pedidos en revisión por cédula o correo (con candado, aunque lleguen a la vez) y 60 envíos cada 10 minutos por conexión.
- El precio, el recargo y la tasa los pone el servidor. Lo que mande el navegador se ignora.
- El enlace del pedido es secreto, va después de `#` y no muestra cédulas, teléfonos ni QR.
- **Riesgo que queda:** alguien con muchas cédulas, correos y conexiones distintas podría apartar boletos con pagos falsos. Se ve en el panel, se puede pausar la venta en la web con un toque y rechazar libera los boletos. Si pasa, el siguiente paso es una verificación contra robots.
