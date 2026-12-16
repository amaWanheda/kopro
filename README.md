# Kopro

Plataforma web para la administración de propiedad horizontal en Colombia (Ley 675 de 2001).

Esta es la **base visual** del proyecto: landing, ingreso del residente, panel de administración y
portal del residente, con datos de demostración. Todavía no hay base de datos, autenticación ni
pasarela conectadas: esas piezas están por definir.

## Comandos

```bash
pnpm install
pnpm dev          # http://localhost:3000
pnpm typecheck    # genera los tipos de rutas y corre TypeScript
pnpm lint
pnpm test         # Vitest (unitarias, junto a cada archivo)
pnpm test:e2e     # Playwright (tests/), en escritorio y móvil
```

## Rutas

| Ruta | Qué es |
| --- | --- |
| `/` | Página de inicio |
| `/ingresar` | Ingreso del residente con cédula o apartamento y código por WhatsApp (solo interfaz) |
| `/admin` | Panel: indicadores, recaudo mensual, pagos recientes, módulos |
| `/admin/pagos` | Tabla de pagos (TanStack Table): búsqueda, filtros, orden y paginación |
| `/admin/modulos` | Módulos activos y bloqueados ("Disponible en el plan completo") |
| `/portal` | Portal del residente: saldo, pagar con PSE, últimos pagos |
| `/portal/pagar` | Resumen de cobro y medio de pago |
| `/portal/pagos` | Historial y comprobantes |

## Diseño

- **Colores**: paleta pastel (lavanda, menta, durazno, cielo, mantequilla, rosa) definida con variables
  CSS en `src/app/globals.css`. Cambia un valor ahí y se actualiza toda la interfaz. Úsalos con clases
  como `bg-mint text-mint-ink`.
- **Tipografía**: Fraunces (serif, títulos) y Plus Jakarta Sans (texto), cargadas con `next/font` en
  `src/app/layout.tsx`.
- **Componentes**: estilo shadcn/ui en `src/components/ui`. `components.json` está listo para
  `pnpm dlx shadcn add <componente>`.
- **Móvil**: barra inferior tipo app en el panel y el portal; barra lateral en escritorio. El portal es
  instalable como PWA (`src/app/manifest.ts`).

## Estructura

```
src/app/(admin)/admin/    panel de la administración
src/app/(portal)/portal/  portal del residente
src/app/(auth)/ingresar/  ingreso
src/components/           UI (ui/, layout/, brand/, modules/, payments/)
src/config/modules.ts     catálogo de módulos y feature flags
src/lib/                  dinero (COP en enteros), fechas (America/Bogota), validación (Zod)
src/server/               sesión, protección de módulos y datos de demostración
tests/                    pruebas e2e
```

## Pendiente

- `src/server/session.ts` devuelve una sesión de demostración. Reemplazarla cuando se elija la
  autenticación (Better Auth o Supabase Auth).
- `src/server/demo-data.ts` se reemplaza por consultas con Drizzle filtradas por `conjunto_id` de la
  sesión, cuando se elija el proveedor de PostgreSQL.
- Exportar a Excel, descargar comprobantes y el botón de pago PSE están deshabilitados hasta conectar
  la pasarela y las tareas en segundo plano.
- Para usar un Chromium ya instalado en las pruebas e2e: `PLAYWRIGHT_CHROMIUM_PATH=/ruta/chrome pnpm test:e2e`.
