# Isekai World — Plataforma de eventos

Boletería digital con QR, check-in y Level Pass para Isekai World Fest (14 y 15 de agosto de 2027) y las ediciones que sigan.

**Estado: Fase 4 de 8.** Funcionan la API, la base de datos y la aplicación web para administración, tiendas, puerta y asistentes. Está lista para montarse en Railway con [docs/produccion.md](docs/produccion.md), pero todavía no ha pasado la revisión externa de seguridad ni la prueba de 5.000 personas: no abras la venta antes. Lo que falta está en [docs/estado.md](docs/estado.md).

## Ponerla en marcha

Necesitas Node 22.12 o superior y PostgreSQL 16.

1. `npm ci`
2. Copia `.env.example` como `.env` y complétalo.
3. Crea la estructura: `node --env-file=.env --import tsx src/migrate.ts`
4. Crea el evento y el primer administrador:
   `ADMIN_EMAIL=tu@correo ADMIN_NAME="Tu nombre" node --env-file=.env --import tsx src/setup.ts`
   Imprime un enlace de un solo uso para crear la contraseña. No existe ninguna clave por defecto.
5. En tres terminales: `npm run dev` (API), `npm run dev:web` (aplicación, en http://localhost:5173) y `npm run dev:worker` (correos). Para usar la aplicación así, `APP_ORIGIN` debe ser `http://localhost:5173`.

En producción, la API sirve también la aplicación ya compilada: `npm run build`, `npm run migrate:prod`, `npm start` y, aparte, `npm run start:worker`.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm test` | Pruebas contra un PostgreSQL real. Usa `TEST_DATABASE_URL`, un usuario que pueda crear bases y roles. Con `npm run build` hecho y Chrome y ffmpeg instalados, también recorre la aplicación en el navegador |
| `npm run load` | Mide la carga en este equipo |
| `npm run typecheck` | Revisa los tipos |

## Dónde está cada cosa

| Ruta | Contenido |
|---|---|
| `migrations/` | Tablas, protecciones de la base, roles y permisos |
| `src/session.ts` | Sesiones y control de acceso de todas las rutas |
| `src/modules/` | Acceso, administración, boletos, ventas, check-in, Level Pass, reportes |
| `src/ticket.ts` | Boleto en PDF |
| `src/worker.ts` | Envío de correos pendientes |
| `web/src/` | Aplicación: acceso, venta, check-in, tienda, Level Pass y `admin/` |
| `test/` | Pruebas y medición de carga |

La especificación de la API se genera sola en `/api/v1/openapi.json` (requiere sesión de administrador).

## Documentación

- [Puesta en producción](docs/produccion.md)
- [Estado y pendientes](docs/estado.md)
- [Decisiones técnicas](docs/decisiones.md)
- [Modelo de datos](docs/datos.md)
- [Seguridad](docs/seguridad.md)
