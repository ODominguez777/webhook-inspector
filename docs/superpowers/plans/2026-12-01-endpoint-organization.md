# Organización inicial de endpoints

> Guía de ejecución por pasos. Cada paso incluye una prueba de la conducta que entrega.

**Objetivo** · Organizar los endpoints actuales del operador por empresa, aplicación y entorno.

**Arquitectura** · El entorno pertenece a una aplicación y la aplicación a una empresa. Cada evento conserva su endpoint de captura. El filtro por entorno consulta la asignación actual del endpoint.

**Stack** · PostgreSQL, SQLx, Axum y Next.js.

**Diseño** · [Webhook Inspector para equipos](../specs/2026-12-01-workspace-webhook-monitor-design.md)

## Contrato y compatibilidad

- `GET /api/environments?after=<uuid>` lista hasta 100 combinaciones y devuelve `next_after` para obtener otra página.
- `POST /api/environments` crea o devuelve una combinación a partir de `organization_name`, `project_name` y `name`. Cada entrada de la respuesta incluye `id`, `name`, `project_id`, `project_name`, `organization_id` y `organization_name`.
- `GET /api/events?environment_id=<uuid>` y `GET /api/endpoints?environment_id=<uuid>` aplican un filtro opcional. La lista de endpoints conserva el cursor `after`.
- La creación de endpoints acepta `environment_id` opcional. La respuesta añade `environment_id`. `PUT /api/endpoints/{id}/environment` actualiza esa asignación y responde `204`.
- Los endpoints existentes se agrupan bajo `Default organization / Default application / Unassigned`. Conservar las claves, IDs y URLs. Las API nuevas usan el acceso del operador y la demo continúa con sus datos sintéticos.

## Pasos

- [x] **Migración y API.** En `tools/test_backend.mjs`, aplicar las primeras tres migraciones en un esquema temporal, guardar un evento y aplicar `0004`. Comprobar que la URL y el cuerpo se conservan y que mover el endpoint cambia el filtro efectivo de sus eventos. Añadir `backend/migrations/0004_organize_webhook_endpoints.sql`, el puerto de organización y las rutas de operador. Validar con `just ci` y `just test-integration`.
- [x] **Inspector.** En la prueba Playwright del operador, crear un entorno, mover un endpoint existente y filtrar sus eventos. Añadir los controles en `frontend/src/features/inspector/` y las rutas explícitas de la API web. Validar con `just frontend-check` y `just test-browser`.
- [x] **Integración.** Revisar en PostgreSQL real el salto de versión, la creación concurrente de una combinación, los IDs inválidos y la protección de las rutas. Probar el movimiento y el filtro en Chromium con los contenedores de producción. Revisar el diff y documentar el uso del selector en el flujo del operador.
