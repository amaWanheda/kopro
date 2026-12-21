# Kopro

Plataforma web para la administración de proyectos de lotes en Colombia. "Kopro" es solo el nombre
interno del repositorio: la marca que ve el usuario está en `src/config/brand.ts`.

## Comandos

```bash
pnpm install
pnpm dev          # http://localhost:3000
pnpm typecheck    # genera los tipos de rutas y corre TypeScript
pnpm lint
pnpm test         # Vitest (unitarias, junto a cada archivo)
pnpm test:e2e     # Playwright (tests/), en escritorio y móvil, con base y Auth locales simulados
pnpm admin:create --email correo@dominio.co --name "Nombre" --role admin --project <id>
```

## Rutas

| Ruta | Qué es |
| --- | --- |
| `/` | Portada e ingreso del residente: proyecto, manzana, lote y cédula. Con sesión, lleva al portal o al panel (`/ingresar` redirige aquí) |
| `/admin/ingresar` | Ingreso de la administración con correo y contraseña |
| `/admin` | Panel: totales del proyecto activo |
| `/admin/lotes` | Lotes: filtros, crear y editar, importar (.xlsx o CSV) y exportar a Excel |
| `/admin/residentes` | Residentes, sus lotes y la autorización de datos (Ley 1581); crear y editar con selector de lotes |
| `/admin/residentes/importar` | Importar residentes desde .xlsx o CSV, con vista previa y plantilla (`/admin/residentes/plantilla`) |
| `/admin/usuarios` | Usuarios del panel en el proyecto |
| `/admin/modulos` | Módulos activos y bloqueados; solo el superadmin los cambia |
| `/admin/proyectos` | Proyectos (solo superadmin) |
| `/admin/pagos` | Pagos del proyecto: filtros, totales, detalle y exportación a Excel |
| `/admin/cuotas` | Cuotas y multas: generación de ordinarias y extraordinarias, y registro de multas a un lote |
| `/admin/cuotas/[id]` | Detalle de una cuota, historial de ajustes y registro de ajustes manuales |
| `/admin/lotes/[id]` | Estado de cuenta de un lote: cuotas pendientes, pagos con su imputación, ajustes y saldo a favor |
| `/portal` | Portal del residente: saldo, pagar con PSE, últimos pagos |
| `/portal/pagar` | Resumen de cobro y medio de pago |
| `/portal/pagos` | Historial y comprobantes |
| `/portal/pagos/[id]/comprobante` | Comprobante imprimible de un pago (también `/admin/pagos/[id]/comprobante`) |
| `/sin-conexion` | Página sin conexión del portal (la muestra el service worker) |

## Diseño

- **Marca**: nombre, lema, logo, colores, fuente y pie de página salen de `src/config/brand.ts`.
- **Colores**: los de marca pasan al tema en `src/app/layout.tsx`; los demás se derivan en
  `src/app/globals.css`. Úsalos con clases como `bg-primary` o `bg-mint text-mint-ink`.
- **Tipografía**: Montserrat, cargada con `next/font` en `src/app/layout.tsx`.
- **Componentes**: estilo shadcn/ui en `src/components/ui`. `components.json` está listo para
  `pnpm dlx shadcn add <componente>`.
- **Móvil**: barra inferior tipo app en el panel y el portal; barra lateral en escritorio. El portal es
  instalable como PWA (`src/app/manifest.ts`).

## PWA y sin conexión

`public/sw.js` es el service worker del portal (sin librerías, según la guía de PWA de Next.js). Se
registra solo en producción desde el ingreso del residente y el portal. Guarda únicamente recursos
estáticos (`/_next/static`, `/brand`, `/icons`, manifest e íconos) y la página `/sin-conexion`, que es
estática y no lleva datos del residente. Las páginas siempre van a la red: sin internet se muestra
`/sin-conexion`, nunca un saldo guardado. No toca `/admin` ni `/api`, ni los datos RSC, server
actions o imágenes optimizadas. `/sw.js` se sirve con `Cache-Control: no-store` y CSP estricta
(`next.config.ts`). Si cambian la página sin conexión o la lógica del service worker, sube
`CACHE_VERSION` en `public/sw.js`.

## Errores (Sentry)

`@sentry/nextjs` con App Router: `src/instrumentation.ts`, `src/instrumentation-client.ts`,
`src/sentry.{server,edge}.config.ts`, `src/app/global-error.tsx` y `withSentryConfig` en
`next.config.ts`. Sin `NEXT_PUBLIC_SENTRY_DSN`, Sentry no se inicializa. Los mapas de fuente solo se
suben si hay `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` y `SENTRY_PROJECT` al compilar.

Habeas Data (`src/lib/sentry/`): en Sentry 11 `sendDefaultPii` ya no existe y lo reemplaza
`dataCollection`, que aquí apaga el usuario, las cookies, las cabeceras, los cuerpos y los query
strings. Además, `beforeSend`, `beforeSendTransaction` y `beforeBreadcrumb` pasan todo por
`scrubEvent`, que quita el usuario, las cookies, el cuerpo y el query string de la petición y las
variables locales de los marcos, y tapa con `[Filtered]` cédulas, celulares, correos, tokens (Bearer,
JWT, llaves de Wompi) y las claves sensibles. Sin Session Replay ni widget de feedback.

## Ingreso

Copia `.env.example` a `.env.local` y corre `pnpm db:migrate`. Los usuarios de la administración
se crean en `/admin/usuarios`; el primero y los `superadmin`, solo con `pnpm admin:create`. No hay
registro público. Los fallos se limitan por IP y por lote o usuario con las variables `LOGIN_*`.

## Pagos con Wompi

Variables `WOMPI_*`, `NEXT_PUBLIC_WOMPI_PUBLIC_KEY` y `APP_URL` en `.env.local` (ver `.env.example`);
se validan con Zod y rechazan llaves de un ambiente distinto a `WOMPI_ENV`.

1. `/portal/pagar` lista las cuotas pendientes del lote con capital e intereses de mora calculados
   al día de hoy (`src/server/payments/late-interest.ts`). El residente paga el total o abona un
   valor parcial desde el mínimo del proyecto.
2. Al pagar, el servidor recalcula el saldo y la imputación (`src/server/payments/allocation.ts`:
   cuota más antigua primero, intereses antes que capital), crea el intento (`payment_intents` y el
   desglose previsto en `payment_intent_allocations`) y envía al residente al Web Checkout de Wompi
   con la firma de integridad y `expiration-time` (vigencia del proyecto, 30 minutos por defecto). Si
   el residente vuelve a pagar el mismo monto con la misma imputación, su intento `pending` aún tiene
   el margen del proyecto (10 minutos por defecto) y Wompi no tiene una transacción conocida con esa
   referencia, se reutiliza; los demás vencen solos.
3. Wompi lo devuelve a `/portal/pagos/resultado?id=`, que consulta el estado con la llave privada y
   solo lo muestra.
4. El webhook `POST /api/webhooks/wompi` (URL de eventos en el panel de Wompi) verifica la firma con
   `WOMPI_EVENTS_SECRET`, confirma estado, monto y referencia con la API de Wompi y, si está aprobado,
   en una sola transacción: cierra el intento, crea el pago, lo imputa con la fecha real del pago,
   guarda el saldo a favor si sobra, numera el comprobante y escribe en `audit_log`. Rechazado,
   anulado o con error cierra el intento. Es idempotente por transacción (`payment_webhook_events`).
   Las inconsistencias y los saldos a favor quedan en `/admin/alertas`.
5. Si un pago aprobado no se puede aplicar (p. ej. falta el IBC de un mes), el webhook responde 200 y
   lo deja **pendiente de aplicar**, con el motivo, en `/admin/alertas`. Tras completar el dato, el
   botón «Reprocesar» (solo `superadmin` y `admin`) vuelve a consultar Wompi y lo aplica con la misma
   lógica y transacción que el webhook; es idempotente.
6. Si Wompi anula (VOIDED) un pago ya aplicado, se confirma en la API y se crea un ajuste inmutable
   `payment_reversal` enlazado al pago, con la mora, el capital y el saldo a favor que revierte. El
   pago y su comprobante no se tocan; el saldo del lote deja de contarlo. Alerta y `audit_log`.

Un intento no es un pago: solo pasa una vez de `pending` a un estado final y nunca se borra.

Imputación de un pago o abono: primero toda la mora de todas las cuotas vencidas, de la más antigua
a la más nueva; solo el excedente va a capital, también de la más antigua a la más nueva. Lo que
sobre queda como saldo a favor.

El saldo a favor (`lot_credits`) se aplica solo al calcular el saldo, con la misma imputación
global, desde el día en que existe (y, para cada cuota, desde el día en que se creó).

### Mora

En `/admin/mora` (solo `superadmin` y `admin`) se edita la tasa de mora del proyecto (% efectivo
anual), los días de vencimiento y de gracia y el abono mínimo, y se registra el IBC certificado de
cada mes (tabla nacional `ibc_rates`). Cada mes se aplica la menor entre la tasa del proyecto y
1,5 × IBC. La mora es interés simple sobre el capital vencido pendiente: por cada tramo,
capital × diaria × días, con diaria = (1 + tasa EA)^(1/365) − 1, y un solo redondeo al peso por
cuota. Si falta el IBC de un mes con mora, el portal no calcula el saldo ni deja pagar (mensaje
genérico al residente y alerta «Falta un parámetro de mora» para la administración).

Un IBC o una tasa de mora que ya usó un pago aplicado (`rate_usages`) queda «En uso, no editable»
(servidor y triggers). Se corrige con «Registrar corrección» (`rate_corrections`): un valor nuevo
con fecha de vigencia y motivo, que rige desde hoy y después del último día ya liquidado, solo
hacia adelante. En `audit_log` queda el valor anterior y el nuevo. Igual con los días de
vencimiento y de gracia (`fee_day_corrections`): una corrección rige para las cuotas desde un mes
posterior al último día ya liquidado.

### Panel de pagos y exportación contable

`/admin/pagos` lista los pagos reales del proyecto en sesión, paginados en el servidor, con filtros
por fechas (hora de Bogotá), estado, manzana y lote o referencia, y los totales del filtro
(recaudado, capital, intereses, saldos a favor generados y anulaciones). El estado se deriva de los
datos inmutables: Aplicado, Pendiente de aplicar, Anulado (pago con ajuste de reversión; el
comprobante no se edita) o Rechazado. `/admin/pagos/[id]` muestra la imputación por cuota, el
comprobante, la transacción de Wompi, los ajustes enlazados y la bitácora.

«Exportar a Excel» (`superadmin`, `admin` y `contador`; el consejo solo ve) descarga el filtro
actual en `.xlsx`: hoja «Pagos» con una línea por cuota imputada (y el saldo a favor) y hoja
«Ajustes y anulaciones». Montos enteros en COP con formato `$1.234.567`, sin cédulas. Cada
exportación queda en `audit_log`. El portal muestra en «Mis pagos» los pagos del lote; el anulado,
como «Anulado» con su motivo.

Comprobante de pago: `/portal/pagos/[id]/comprobante` (residente, solo los pagos de su lote) y
`/admin/pagos/[id]/comprobante` (cualquier rol del panel, solo del proyecto en sesión). Muestra la
razón social, el NIT, la dirección, el teléfono, el lema y el logo de `src/config/brand.ts`, el número, la fecha y hora de Bogotá, el
proyecto y su NIT, manzana y lote, el valor, el medio de pago, las referencias y la imputación (mora
y capital por cuota, y el saldo a favor generado). Sin cédula ni nombre del residente. Un pago
anulado conserva su comprobante, marcado «ANULADO». «Descargar PDF» usa la impresión del navegador
(estilos `@media print`). Se enlaza desde «Mis pagos» y desde el detalle del pago en el panel.

### Cuotas

`/admin/cuotas` (módulo `payments`) lista las cuotas del proyecto en sesión con filtros por periodo
y tipo. `superadmin` y `admin` las generan; `consejo` y `contador` solo ven. Se elige el periodo
(mes; se guarda como el día 1), el tipo, el valor en pesos (el que aprobó la asamblea; nunca hay
uno por defecto) y el acta. La vista previa muestra los lotes vendidos, los que ya tenían la cuota,
los que la recibirán y el valor total, y avisa si el periodo ya está vencido. Solo reciben cuota los
lotes vendidos, todos con el mismo valor. La ordinaria es idempotente por el índice único (lote,
periodo): repetirla no duplica. Al confirmar, todo va en una transacción con una entrada
`fee.created` por cuota y una `fees.generated` del lote de generación en `audit_log`. Si los lotes
cambiaron desde la vista previa, no se genera nada.

«Registrar multa», en la misma pantalla, carga una multa (`kind = 'fine'`) a un solo lote vendido:
periodo, manzana y lote, valor, motivo (obligatorio, máx. 300 caracteres) y acta o decisión del
consejo. Puede haber varias por lote y periodo. Las multas no generan mora y se imputan después de
la ordinaria y la extraordinaria del mismo periodo. El portal, el detalle del pago y la exportación
las muestran como «Multa».

Cada cuota tiene su detalle en `/admin/cuotas/[id]`: valor generado, ajustes, lo pagado, lo que se
debe hoy y el historial de ajustes. Un ajuste manual (`adjustments.kind = 'manual'`) es la única forma
de corregir una cuota: valor entero distinto de cero (positivo aumenta la deuda, negativo la
disminuye) y motivo obligatorio (máx. 300 caracteres). Cambia el capital desde el origen, así que el
saldo y la mora se recalculan como si la cuota siempre hubiera tenido ese valor. Solo `superadmin` y
`admin` lo registran, en dos pasos: el aviso de confirmación muestra el capital nuevo y el saldo a
favor que generaría (capital y mora), y al confirmar no se registra si ese saldo cambió entre tanto. El
capital no puede quedar por debajo de $0 (lo máximo que se puede disminuir es todo el capital de la
cuota). Si un ajuste negativo deja el capital ya pagado por encima del capital nuevo, o la mora ya
pagada por encima de la recalculada desde el origen, se acepta y lo que sobra (capital + mora) pasa a
un solo saldo a favor del lote (`lot_credits.adjustment_id`, con `refunded_capital` y
`refunded_interest`, disponible desde el momento del ajuste), con alerta para la administración. En el
cálculo, ese saldo a favor es una devolución de lo pagado de más en su cuota: la cuota queda en 0, sin
contarse dos veces, y el saldo se imputa a las demás con la regla global (primero la mora de todas,
luego el capital). Los pagos y su imputación (`payment_allocations`) no se tocan. Es inmutable: una
corrección es otro ajuste. En `audit_log` quedan el capital y la mora de la cuota antes y después y,
si hubo saldo a favor (`lot_credit.created`), el desglose del sobrante en capital y mora.

### Estado de cuenta del lote

`/admin/lotes/[id]` (enlace «Estado de cuenta» en `/admin/lotes`, solo con el módulo `payments`)
muestra el saldo de un lote con el mismo cálculo que ve el residente (`computeLotBalance` →
`lotStatement`, en `src/server/lot-account.ts`): cuotas pendientes con capital, mora, vencimiento y
último día sin mora; pagos con su imputación por cuota y el saldo a favor que generaron; ajustes
manuales y anulaciones; y el saldo a favor disponible. Es de lectura para `superadmin`, `admin`,
`consejo` y `contador`, y solo abre lotes del proyecto en sesión (otro id da 404). Si falta el IBC de
un mes o la tasa del proyecto, la administración ve qué parámetro falta, con enlace a `/admin/mora`,
en lugar del mensaje genérico del residente.

### Residentes y lotes

Cada lote tiene como máximo un residente; un residente puede tener varios lotes del mismo proyecto.
La base lo exige con `lot_residents_project_lot_unique` (`project_id`, `lot_id`). Al crear, editar o
importar, `syncResidentLots` (`src/server/residents.ts`) bloquea los lotes, comprueba que sean del
proyecto de la sesión, que nadie más los tenga y que los nuevos estén `disponibles`; los nuevos pasan a
`vendido` en la misma transacción, con `lot.assigned` en `audit_log` (estado y residente antes y
después). Quitarle un lote a un residente registra `lot.unassigned` y no cambia el estado: el lote
sigue vendido hasta que se cambie en Lotes. Un lote vendido sin residente no se puede asignar.

El formulario pide al menos un lote, elegido en un selector con búsqueda que solo lista los lotes
disponibles y sin residente (`listFreeLots`). La importación acepta las columnas nombre, cédula,
teléfono, correo, manzana y lote (teléfono y correo opcionales); varias filas con la misma cédula son
un residente con varios lotes. La vista previa muestra el error de cada fila (faltan datos, el lote no
existe, ya está asignado, está vendido, está repetido en el archivo, o la cédula ya existe o trae otros
datos) y solo se importa si no hay ninguno, todo en una transacción (`resident.created` por residente,
`lot.assigned` por lote y `resident.imported` con los totales, sin cédulas ni teléfonos). Los
residentes importados quedan con la autorización de datos pendiente: la dan en su primer ingreso al
portal.

## Estructura

```
src/app/(admin)/admin/    panel de la administración
src/app/(portal)/portal/  portal del residente
src/app/(auth)/           portada e ingreso del residente
src/components/           UI (ui/, layout/, brand/, modules/, payments/)
src/config/modules.ts     catálogo de módulos y feature flags
src/lib/                  dinero (COP en enteros), fechas (America/Bogota), validación (Zod)
src/server/               sesión, protección de módulos y pagos (payments/, wompi/)
tests/                    pruebas e2e
```

## Pendiente

- Descargar el comprobante en PDF está deshabilitado hasta definir las tareas en segundo plano.
- Para usar un Chromium ya instalado en las pruebas e2e: `PLAYWRIGHT_CHROMIUM_PATH=/ruta/chrome pnpm test:e2e`.
