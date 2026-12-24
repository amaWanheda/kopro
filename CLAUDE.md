# CLAUDE.md

Idioma: responde siempre en español de España. Solo el código, las tablas y las variables van en inglés; los textos de la interfaz, en español de Colombia.

Reglas del proyecto: cada vez que el usuario dé una regla nueva o cambie una, se actualizan en el mismo momento las instrucciones del proyecto en Claude y este CLAUDE.md, para que siempre digan lo mismo. Nunca le pidas al usuario que las cambie él. Si trabajas en Claude Code y no puedes cambiar las instrucciones del proyecto, actualiza este archivo e indica en el resumen qué regla cambió.

Plataforma web SaaS para la administración de proyectos de lotes en Colombia.
Multi-proyecto: varios proyectos en el mismo sistema, con datos aislados.
Primer proyecto: MONTELUZ (el listado de lotes está en el PDF del proyecto; se ignoran los precios). El software se llama Kopro; en este proyecto lo personalizamos para el cliente SERVIGESTION PROCAMPESTRE S.A.S. (su marca es la que ve el usuario final). Más adelante el mismo software se usará para otros clientes: la marca (nombre, logo, lema, colores, tipografía, datos legales) va en una configuración de marca separada del código, nunca escrita a mano en los componentes, para poder cambiarla por cliente sin tocar la lógica.

## Cliente y marca (configuración actual)

Cliente: SERVIGESTION PROCAMPESTRE S.A.S. (razón social según su RUT). Lema: "Solución Integral 360°". Servicios: Inmobiliaria, Administración, Mantenimiento y Gestión Tributaria.

Colores de marca (los únicos de la identidad; úsalos en toda la UI como variables de tema de Tailwind/shadcn alimentadas por la configuración de marca, nunca repetidos a mano):

- Verde (primario): `#29795E`
- Azul marino (secundario): `#173250`

Neutros (blanco, grises) solo para fondos, bordes y texto. Verifica contraste AA en texto y botones.

Tipografía: Montserrat (Google Fonts, cargada con `next/font`) como fuente única de la UI, definida en la configuración de marca. Pesos: 800 para títulos principales, 600 para subtítulos y botones, 400/500 para texto.

## Etapa actual: DESARROLLO

Todo es de prueba hasta lograr lo que queremos. No hay datos reales ni producción. Claude puede borrar, editar y crear datos en la base de datos de desarrollo, resetearla, rehacer migraciones y eliminar o reescribir código y archivos sin pedir confirmación. Las reglas de diseño de la app (dinero inmutable, `audit_log`, aislamiento por proyecto) se siguen implementando en el código: lo que se puede borrar libremente son los datos y el código de prueba, no esas garantías del producto. Esta libertad no incluye git ni secretos.

## Entornos

- Desarrollo: en local, con MariaDB 11.8 instalada con Homebrew.
- Pruebas: app en Vercel y MariaDB en Layerbase (con ProxySQL delante), solo con datos ficticios. Conexión con TLS verificado, obligatorio fuera de local. Los comandos `*:preview` (`db:check:preview`, `db:migrate:preview`, `db:seed:preview`, `admin:create:preview`) leen `.env.preview.local` y los ejecuta Juan.
- Producción (más adelante, con operaciones reales): todo en Hostinger, en un plan web o cloud (app y base de datos MariaDB, compatible con MySQL). Sin Vercel ni Layerbase. Aún no se ha contratado.
- Supabase ya no se usa: el código pasó de PostgreSQL a MariaDB.

## Modelo de negocio

Quién fija las reglas de negocio: el cliente, como administrador. El software se construye según sus instrucciones, sin depender de aprobaciones de una asamblea, que aún no existe. Los apartados del software para actas de asamblea se conservan para el futuro.

- **Proyecto** (antes "conjunto"): agrupa los lotes. Lo crea un `superadmin` y la lista crece con cada proyecto nuevo.
- **Lote** (antes "unidad"/"apartamento"): pertenece a un proyecto y tiene número de manzana, número de lote, área en m², ubicación (`esquinero` o `medianero`) y estado (`disponible` o `vendido`). Único por proyecto + manzana + lote.
- **Residente/cliente**: persona asociada a uno o más lotes de un proyecto.

### Ingreso del residente al portal

1. Selecciona el proyecto de una lista de proyectos activos.
2. Número de manzana.
3. Número de lote.
4. Número de cédula.

Entra directo, sin código OTP. Toda búsqueda se filtra por el proyecto elegido. Ante cualquier fallo, mensaje genérico que no revele si la cédula o el lote existen. Limita los intentos fallidos por IP y por lote.

### Ingreso de administración

Ingreso de administración (`superadmin`, `admin`, `consejo`, `contador`) al portal del administrador: correo y contraseña con Better Auth (adaptador de Drizzle sobre MariaDB), sin registro público. El rol y el estado están en `staff_members` y, junto con los proyectos asignados, se comprueban en el servidor en cada acción. Invitación y restablecimiento con enlace de un solo uso y caducidad; el superadmin nunca ve ni escribe contraseñas ajenas. Mensaje genérico ante fallos y límite de intentos fallidos.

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
- MariaDB + Drizzle ORM (dialecto `mysql`). Todo cambio de esquema va con migración versionada.
- Zod para validar toda entrada: formularios, server actions, route handlers, webhooks, importaciones.
- UI: shadcn/ui + Tailwind; tablas con TanStack Table. Portal del residente como PWA.
- Pagos: PSE mediante pasarela con webhooks.
- Mensajería: WhatsApp Cloud API, SMS como respaldo, correo transaccional.
- Tareas en segundo plano con reintentos (mensajes, comprobantes, conciliación).
- Hosting: Vercel en pruebas; Hostinger en producción (ver Entornos). Errores: Sentry.

Decidido: MariaDB en Hostinger como base de datos de producción, pasarela Wompi. Ingreso del residente: proyecto + manzana + lote + cédula, sin OTP, con sesión propia en MariaDB (`resident_sessions`, solo el hash del token, cookie httpOnly). Ingreso de administración: correo y contraseña con Better Auth.

POR DEFINIR (no elijas sin preguntar): tareas en segundo plano (Trigger.dev o Inngest); proveedor de WhatsApp/SMS. El correo lo dará Hostinger al contratar el plan de producción. Pendiente del cliente: las llaves de Wompi (Sandbox) y lo necesario para la facturación electrónica con la DIAN.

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
- Restricciones en la base de datos (únicos, foreign keys, checks). Ejemplo: una sola cuota por lote y periodo.
- Interés de mora: tasa configurable con tope legal (sin superar la usura). Nunca la dejes fija en el código.
- Las cuotas se cargan como parámetro, nunca fijas en el código.
- Las cuotas se generan solo para los lotes vendidos, con el mismo valor para todos.
- Toda acción sobre dinero o datos personales se registra en `audit_log` (actor, acción, entidad, antes/después, fecha).
- Todo cálculo de dinero lleva pruebas unitarias, incluidos los casos límite.
- Saldo a favor: lo que se paga de más, en un pago o por un ajuste posterior, queda disponible en el lote y no se aplica solo. El admin decide, por todo o por una parte: aplicarlo a las cuotas (primero las vencidas y después la siguiente) o registrar su devolución, que se hace fuera de Kopro. Mientras no decida, la mora de las cuotas vencidas corre normal. Cada saldo a favor y cada decisión se registran en `audit_log`, y cada saldo a favor genera una alerta para la administración.
- "Total a pagar hoy" es el mismo en el panel y en el portal: las cuotas vencidas con su mora y las que ya se pueden pagar. Las cuotas futuras se muestran aparte y no suman.

## Mora (cuotas de administración del condominio)

- Tasa de mora: siempre el máximo legal de cada mes, 1,5 × IBC de consumo y ordinario certificado por la Superfinanciera, redondeado a dos decimales. Ejemplo: diciembre de 2026, IBC 19,51 %, tasa de mora 29,27 % efectivo anual. Nunca fija en el código.
- El IBC se obtiene solo cada mes del conjunto `pare-7x5i` de datos.gov.co, se aplica sin confirmación y se avisa al admin. Si el dato no ha llegado, se alerta al admin para que lo registre a mano en el panel. Se guarda el historial por mes y la mora se liquida por tramos cuando cambia.
- Mes sin IBC: nunca se usa el del mes anterior ni una tasa supuesta. Lo que necesite calcular mora con ese mes espera hasta que llegue el dato o el admin lo registre. Quien no debe mora puede pagar con normalidad.
- La cuota ordinaria vence el día 1 de cada mes. Se puede pagar sin intereses hasta el día 5. Si se paga desde el día 6, los intereses se cuentan desde el día 2 (el día siguiente al vencimiento) hasta el día del pago.
- Cálculo por días exactos de retraso, con la tasa diaria equivalente a la efectiva anual: (1 + tasa)^(1/365) − 1.
- Interés simple, nunca compuesto: capital × tasa diaria × días.
- Interés solo sobre el capital vencido, nunca sobre intereses (sin anatocismo).
- Cálculo interno con precisión decimal exacta (nunca float). El interés de cada cuota se redondea una sola vez al peso más cercano; se guarda y se cobra como entero.
- Las cuotas extraordinarias y las multas no generan intereses de mora.
- Pagos parciales: primero toda la mora de todas las cuotas vencidas y luego el capital, empezando por la cuota más antigua.

## Sección Pagos del panel

- Se llama "Pagos" en el menú, tanto en móvil como en computador. No usar "Pagos en línea".
- Al entrar muestra por defecto el mes en curso: del día 1 hasta hoy (`America/Bogota`), en las tarjetas y en la lista. El usuario puede filtrar para ver otras fechas.

## Multi-proyecto y seguridad

- Toda tabla de negocio tiene `project_id`, y toda consulta filtra por él. Nunca confíes en un `project_id` que llegue del cliente: tómalo de la sesión (en el ingreso, valida en el servidor que el proyecto elegido exista y esté activo).
- Roles: `superadmin`, `admin`, `consejo` (solo lectura), `contador` (solo lectura y exportación), `residente`.
- Admin, consejo y contador pueden tener acceso a uno o varios proyectos, con el mismo rol en todos. El superadmin elige los proyectos al invitar o editar al usuario.
- Verifica permisos en el servidor en cada server action y route handler.
- Ley 1581 (Habeas Data): solo los datos mínimos, autorización registrada y nada de cédulas, teléfonos ni tokens en los logs.
- Secretos solo en variables de entorno. Nunca los subas al repositorio.

## Secciones del software (sin módulos ni planes)

Kopro no se vende por suscripción ni por módulos: es un software para un cliente único que compra el producto completo y se entrega por versiones. No hay módulos activables por proyecto, feature flags comerciales ni textos de venta como "Disponible en el plan completo" u "Opción 2".

Las secciones son solo partes de la navegación. Las que aún no están desarrolladas se ven en el menú como bloqueadas con un texto neutro ("Próximamente") y su ruta también se bloquea en el servidor hasta que exista el código.

- Versión 1 (en desarrollo): ingreso del residente, saldo, pago PSE, comprobante automático, panel de pagos, exportación contable a Excel.
- Próximas secciones: recordatorios, estado de cuenta, mora, acuerdos de pago, paz y salvo, reservas, PQR, circulares, portería, asambleas y mantenimiento.

## Convenciones

- Código, tablas y variables en inglés; textos de la interfaz en español de Colombia.
- Moneda en formato `$1.234.567` (es-CO, sin decimales) y zona horaria `America/Bogota`.
- Cambios enfocados en lo pedido; en desarrollo se puede borrar o reescribir lo necesario para lograrlo.
- En un bug: primero escribe una prueba que lo reproduzca, luego corrígelo desde la causa raíz.
- Si falta una regla de negocio que involucre dinero, pregunta antes de suponer.
- No inventes APIs ni opciones de librerías: revisa la documentación o el código existente.
- Ahorro de tokens: lee solo los archivos que vas a editar o que el prompt nombra. No explores el repositorio salvo que sea imprescindible. Mientras trabajas, ejecuta solo las pruebas afectadas, y la batería completa una vez al final.

## Git

- Todos los cambios se hacen en local. Claude no hace commits, no crea ramas, no hace push ni merge: de eso se encarga Juan.
