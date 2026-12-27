# Isekai World — Plataforma de eventos

Boletería digital con QR, check-in y Level Pass para Isekai World Fest (14 y 15 de agosto de 2027) y las ediciones que sigan.

**Estado: Fase 3 de 8.** Aquí está la API con su base de datos. Todavía no hay pantallas, así que no se puede usar en un evento. Lo que falta está en [docs/estado.md](docs/estado.md).

## Ponerla en marcha

Necesitas Node 22.12 o superior y PostgreSQL 16.

1. `npm ci`
2. Copia `.env.example` como `.env` y complétalo.
3. Crea la estructura: `node --env-file=.env --import tsx src/migrate.ts`
4. Crea el evento y el primer administrador:
   `ADMIN_EMAIL=tu@correo ADMIN_NAME="Tu nombre" node --env-file=.env --import tsx src/setup.ts`
   Imprime un enlace de un solo uso para crear la contraseña. No existe ninguna clave por defecto.
5. `npm run dev` (API) y `npm run dev:worker` (correos)

En producción: `npm run build`, `npm run migrate:prod`, `npm start` y, aparte, `npm run start:worker`.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm test` | Pruebas contra un PostgreSQL real. Usa `TEST_DATABASE_URL`, un usuario que pueda crear bases y roles |
| `npm run load` | Mide la carga en este equipo |
| `npm run typecheck` | Revisa los tipos |

## Dónde está cada cosa

| Ruta | Contenido |
|---|---|
| `migrations/` | Tablas, protecciones de la base, roles y permisos |
| `src/session.ts` | Sesiones y control de acceso de todas las rutas |
| `src/modules/` | Acceso, administración, boletos, ventas, check-in, Level Pass, reportes |
| `src/worker.ts` | Envío de correos pendientes |
| `test/` | Pruebas y medición de carga |

La especificación de la API se genera sola en `/api/v1/openapi.json` (requiere sesión de administrador).

## Documentación

- [Estado y pendientes](docs/estado.md)
- [Decisiones técnicas](docs/decisiones.md)
- [Modelo de datos](docs/datos.md)
- [Seguridad](docs/seguridad.md)
