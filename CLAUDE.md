# CLAUDE.md

Plataforma web SaaS para administración de propiedad horizontal (Ley 675 de 2001) en Colombia.
Multi-conjunto: varias copropiedades en el mismo sistema, con datos aislados.
Primer cliente: 1.800 unidades, plan "Opción 1" (pagos en línea). Nombre comercial: por definir; no lo inventes.

## Comandos

- `pnpm dev`: servidor local
- `pnpm typecheck`: TypeScript sin emitir
- `pnpm lint`: ESLint
- `pnpm test`: Vitest (unitarias)
- `pnpm test:e2e`: Playwright
- `pnpm db:generate` / `pnpm db:migrate`: migraciones con Drizzle

Antes de dar una tarea por terminada: `pnpm typecheck && pnpm lint && pnpm test` sin errores.

## Stack

- Next.js (App Router) + TypeScript en modo estricto. Prohibido `any` y `@ts-ignore`.
- PostgreSQL + Drizzle ORM. Todo cambio de esquema va con migración versionada.
- Zod para validar toda entrada: formularios, server actions, route handlers, webhooks, importaciones.
- UI: shadcn/ui + Tailwind; tablas con TanStack Table. Portal del residente como PWA.
- Pagos: PSE mediante pasarela con webhooks.
- Mensajería: WhatsApp Cloud API, SMS como respaldo, correo transaccional.
- Tareas en segundo plano con reintentos (mensajes, comprobantes, conciliación).
- Hosting: Vercel. Errores: Sentry.

POR DEFINIR (no elijas sin preguntar): proveedor de PostgreSQL (Supabase o Neon), autenticación (Better Auth o Supabase Auth), tareas en segundo plano (Trigger.dev o Inngest), pasarela (Wompi, ePayco o PayU) y proveedor de WhatsApp/SMS.

## Estructura

- `src/app/(admin)/`: panel de la administración
- `src/app/(portal)/`: portal del residente
- `src/app/api/webhooks/`: webhooks de la pasarela y de la mensajería
- `src/db/schema/`: esquema Drizzle, un archivo por dominio
- `src/server/`: lógica de negocio, sin dependencias de UI
- `src/lib/`: utilidades (dinero, fechas, validación)
- `tests/`: pruebas e2e. Las unitarias van junto al archivo (`*.test.ts`).

## Reglas de dinero (no negociables)

- Montos en COP como enteros (`bigint`/`integer`). Nunca `float`, `number` decimal ni `numeric` con decimales.
- Pagos, cargos y ajustes son inmutables: no se borran ni se editan. Las correcciones se hacen con un ajuste o nota registrado.
- Pago + actualización de saldo + comprobante en una sola transacción.
- Webhooks: verifica la firma y procésalos de forma idempotente por referencia de transacción.
- Restricciones en la base de datos (únicos, foreign keys, checks). Ejemplo: una sola cuota por unidad y periodo.
- Interés de mora: tasa configurable con tope legal (1,5 veces el interés bancario corriente, sin superar la usura, art. 30 de la Ley 675). Nunca la dejes fija en el código.
- Las cuotas las fija la asamblea: se cargan como parámetro.
- Toda acción sobre dinero o datos personales se registra en `audit_log` (actor, acción, entidad, antes/después, fecha).
- Todo cálculo de dinero lleva pruebas unitarias, incluidos los casos límite.

## Multi-conjunto y seguridad

- Toda tabla de negocio tiene `conjunto_id`, y toda consulta filtra por él. Nunca confíes en un `conjunto_id` que llegue del cliente: tómalo de la sesión.
- Roles: `superadmin`, `admin`, `consejo` (solo lectura), `contador` (solo lectura y exportación), `residente`.
- Verifica permisos en el servidor en cada server action y route handler.
- Ley 1581 (Habeas Data): solo los datos mínimos, autorización registrada y nada de cédulas, teléfonos ni tokens en los logs.
- Secretos solo en variables de entorno. Nunca los subas al repositorio.

## Módulos y feature flags

Cada conjunto tiene módulos activables. Lo no contratado se muestra bloqueado ("Disponible en el plan completo") y se protege también en el servidor.

- `payments` (Opción 1, activo): OTP por WhatsApp/SMS con cédula o apartamento, saldo, pago PSE, comprobante automático, panel de pagos, exportación contable a Excel.
- `portfolio`, `reservations`, `pqr`, `announcements` (Opción 2): recordatorios, estado de cuenta, mora, acuerdos de pago, paz y salvo, reservas, PQR, circulares.
- `gatehouse`, `assemblies`, `maintenance` (futuro).

## Convenciones

- Código, tablas y variables en inglés; textos de la interfaz en español de Colombia.
- Moneda en formato `$1.234.567` (es-CO, sin decimales) y zona horaria `America/Bogota`.
- Cambios mínimos y enfocados: no refactorices ni renombres lo que no se pidió.
- En un bug: primero escribe una prueba que lo reproduzca, luego corrígelo desde la causa raíz.
- Si falta una regla de negocio que involucre dinero, pregunta antes de suponer.
- No inventes APIs ni opciones de librerías: revisa la documentación o el código existente.

## Git

- Todos los cambios se hacen en local. Claude no hace commits, no crea ramas, no hace push ni merge: de eso se encarga Juan.
