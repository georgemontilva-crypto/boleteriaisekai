# Puesta en producción

Cómo montar la plataforma en Railway, comprobarla y operarla. La infraestructura está descrita en `.railway/railway.ts`.

## Qué se crea

| Pieza | Para qué | Público |
|---|---|---|
| `web` (2 copias) | La aplicación y la API | Sí |
| `correos` | Envía correos y, antes de arrancar, aplica las migraciones | No |
| `Postgres` | Base de datos, con respaldo diario y semanal | No |
| `comprobantes` | Fotos de pagos y arte de boletos, cifrados | No |

Railway cobra por uso. Los respaldos y la recuperación a un momento exacto necesitan el plan **Pro**: no abras la venta sin él.

## Antes de empezar

1. **Dirección definitiva.** Los correos y los PDF la llevan escrita: si cambia después de vender, deja la anterior en `OLD_HOSTS` y conectada en Railway, o los enlaces ya entregados dejan de funcionar. Escríbela en `DOMAIN`, en `.railway/railway.ts`.
2. **Correo.** Una cuenta de Resend con el dominio del remitente verificado.
3. **Repositorio privado.** No contiene claves, pero no hay motivo para publicar cómo funciona la seguridad.

## Montarla

> El 27 de diciembre de 2026 se hizo desde el conector de Railway, con los mismos nombres y valores de `.railway/railway.ts` (claves incluidas, generadas por Railway). Los pasos 1 y 2 ya no hacen falta. Si alguna vez aplicas el archivo sobre ese proyecto, lee antes el plan completo y no aceptes nada que borre o regenere `ENC_KEYS`, `HASH_KEY`, `Postgres` o `comprobantes`.

1. Instala la herramienta de Railway, entra con `railway login`, crea el proyecto y enlázalo con `railway link`.
2. `railway config plan` muestra lo que se va a crear. Revísalo y aplica con `railway config apply`.
3. En `correos`, agrega `ADMIN_EMAIL`, `ADMIN_NAME`, `RESEND_API_KEY` y `MAIL_FROM` (por ejemplo, `Isekai World <boletos@tudominio.com>`).
4. En `web`, agrega el dominio y crea en tu proveedor los registros DNS que indique Railway. Si `DOMAIN` está vacío, genera el dominio de Railway **antes** de desplegar.
5. Vuelve a desplegar `correos`. La web espera sola a que termine la base.
6. En el registro del despliegue de `correos` aparece tu enlace para crear la contraseña. Vence en 72 horas y sirve una vez. Si venció, vuelve a desplegar y saldrá otro.

### Conectar los stands de la web

La boletería pregunta cada minuto a `isekaiworld.co` qué stands están pagados por completo. La web nunca crea cuentas ni cupos: cada stand espera en «Tiendas y permisos» hasta que lo apruebas.

1. `correos` lleva `STANDS_URL` y `STANDS_KEY`. Al desplegar, su registro muestra la clave **pública**.
2. En el servicio de la web, esa clave va en `BOLETERIA_PUBLIC_KEY`. Para apagar la conexión, quítala.
3. Un stand pagado con Cashea aparece cuando en la web se confirma su orden o se registra el resto como pagado.

Si un stand se anula en la web, su tienda se bloquea sola. Si se anulan más de tres en una hora, no se bloquea ninguna y te pregunta: suele ser un error.

### Guarda las claves ese mismo día

Copia `ENC_KEYS` y `HASH_KEY` del servicio `correos` a un gestor de contraseñas. **Sin ellas, un respaldo de la base no sirve:** no se recuperan cédulas, teléfonos, comprobantes ni códigos QR. Después puedes sellarlas en Railway.

## Comprobar que quedó bien

- [ ] `https://TU-DOMINIO/api/v1/ready` responde `{"ok":true}`
- [ ] Entras con contraseña y segundo factor
- [ ] En «Reportes y auditoría», tu inicio de sesión aparece una sola vez, y la IP registrada en la base es la tuya
- [ ] Una venta de prueba guarda la foto, llega el correo y el PDF abre
- [ ] El QR se lee desde un iPhone y un Android, y el segundo intento sale en rojo
- [ ] Se instala en la pantalla de inicio y el boleto abre en modo avión

Haz este ensayo **antes** de cargar datos reales. El historial no se puede borrar, así que al terminar se elimina la base `Postgres` y se crea de nuevo, vacía.

## Antes de la primera venta real

- [ ] Activada la recuperación a un momento exacto (pestaña Backups de Postgres) y **probada una restauración**
- [ ] Revisión externa de seguridad, con sus hallazgos corregidos
- [ ] Prueba de carga con 5.000 personas en este mismo servidor
- [ ] Aviso de privacidad revisado por un abogado
- [ ] Precios, cuentas de cobro, tasa del día y arte oficial cargados
- [ ] Venta cerrada en `isekai-store`, y sus boletos ya vendidos resueltos
- [ ] Un segundo super administrador, por si pierdes tu teléfono

## Los días del evento

- El día anterior, sube `WEB_COPIES` a 4 y aplica. Cada copia usa hasta 10 conexiones de la base: con más de 8 copias, agrega antes un agrupador de conexiones.
- Sube `RATE_LIMIT_PER_IP` a 60000: todo el recinto puede salir por una sola dirección.
- No despliegues cambios esos dos días salvo una emergencia.
- Lleva datos móviles de dos operadoras para la puerta. Todavía no se puede validar sin conexión.

## Si algo falla

| Situación | Qué hacer |
|---|---|
| Un despliegue salió mal | Railway mantiene la versión anterior si la nueva no arranca. Si arrancó pero falla, vuelve a la anterior desde Deployments |
| Se cobró a una cuenta equivocada | «Fechas y módulos» → Suspender ahora la venta. Luego revisa «Cuenta de cobro cambiada» en la auditoría |
| Se perdió el teléfono de alguien del equipo | «Personas» → Bloquear. Se cierra al instante |
| «Sin conexión con la web» | Las tiendas con acceso siguen igual. Revisa que la web responda y que `BOLETERIA_PUBLIC_KEY` sea la del registro de `correos` |
| No llegan los correos | El Resumen lo avisa y permite reintentar. Los boletos siguen siendo válidos |
| Datos dañados | Restaura la base a un momento anterior como servicio nuevo, compárala y cambia la conexión |
| Se filtró una clave de cifrado | Agrega una nueva delante en `ENC_KEYS`: `2:nueva,1:anterior`. **No quites la anterior:** los datos viejos la necesitan |

La base y el almacén de comprobantes se respaldan por separado: el almacén de Railway **no tiene respaldos automáticos**. Descarga los comprobantes verificados por lo menos una vez por semana mientras dure la venta.
