# CLAUDE.md

Idioma: responde siempre en español de España. Solo el código, las tablas y las variables van en inglés; los textos de la interfaz, en español de Colombia.

Reglas del proyecto: cada vez que el usuario dé una regla nueva o cambie una, se actualizan en el mismo momento las instrucciones del proyecto en Claude y este CLAUDE.md, para que siempre digan lo mismo. Nunca le pidas al usuario que las cambie él. Si trabajas en Claude Code y no puedes cambiar las instrucciones del proyecto, actualiza este archivo e indica en el resumen qué regla cambió.

Plataforma web SaaS para la administración de proyectos de lotes en Colombia.
Multi-proyecto: varios proyectos en el mismo sistema, con datos aislados.
Primer proyecto: MONTELUZ (el listado de lotes está en el PDF del proyecto; se ignoran los precios). El software se llama Kopro; en este proyecto lo personalizamos para el cliente SERVIGESTION PROCAMPESTRE S.A.S. (su marca es la que ve el usuario final). Más adelante el mismo software se usará para otros clientes: la marca (nombre, logo, lema, colores, tipografía, datos legales) va en una configuración de marca separada del código, nunca escrita a mano en los componentes, para poder cambiarla por cliente sin tocar la lógica.

## Cliente y marca (configuración actual)

Cliente: SERVIGESTIÓN PROCAMPESTRE S.A.S. (razón social según su RUT, con tilde; la marca visible se escribe SERVIGESTION PROCAMPESTRE). Lema: "Solución Integral 360°". Servicios: Inmobiliaria, Administración, Mantenimiento y Gestión Tributaria.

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
- Nombres visibles del estado del lote: «Con propietario» (valor interno vendido) y «Sin propietario» (valor interno disponible). En pantallas, Excel, mensajes y correos nunca se escribe «Vendido» ni «Disponible» para referirse a un lote. En estas reglas, «vendido» y «disponible» nombran los valores internos, que no cambian en la base de datos ni en el código.
- Un lote vendido siempre tiene al menos un residente; solo los disponibles pueden estar sin él. Al pasar un lote a vendido se le asigna su residente en la misma operación. Si un lote vendido se queda sin su último residente, pasa a disponible en esa misma operación. Se valida en el servidor en todas las vías (panel, importación y residentes).
- **Residente/cliente**: persona asociada a uno o más lotes de un proyecto. Por ahora, cada lote admite un solo residente.

### Ingreso del residente al portal

1. Selecciona el proyecto de una lista de proyectos activos.
2. Número de manzana.
3. Número de lote.
4. Número de cédula.

Entra directo, sin código OTP. Toda búsqueda se filtra por el proyecto elegido. Ante cualquier fallo, mensaje genérico que no revele si la cédula o el lote existen. Limita los intentos fallidos por IP y por lote.

Política de tratamiento de datos: el residente la acepta una sola vez, en su primer ingreso, con una casilla obligatoria que ve después de validar sus datos y antes de entrar al portal. Se guarda la fecha, el medio y la versión aceptada. Solo se le vuelve a pedir si cambia la versión de la política. Se comprueba en el servidor.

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

Tareas en segundo plano: Inngest (instalado en la Fase 2c de la facturación).

POR DEFINIR (no elijas sin preguntar): proveedor de WhatsApp/SMS. El correo lo dará Hostinger al contratar el plan de producción. Pendiente del cliente: las llaves de Wompi (Sandbox) y lo necesario para la facturación electrónica con la DIAN.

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
- Cuotas extraordinarias: se cargan a todos los lotes vendidos, con el mismo valor para todos y una nota obligatoria que explica el motivo, visible para la administración y para el residente. Se pueden corregir igual que la ordinaria. Cuando un lote pasa a vendido, las extraordinarias de meses futuros ya creadas se le aplican completas; si hay una en el mes en curso, el admin elige, como con la ordinaria, si aplica el 100 %, el proporcional a los días, un valor específico o no aplica; las de meses anteriores no se le aplican.
- Importación de residentes: si un lote pasa a vendido y hay cuota ordinaria o extraordinaria en el mes en curso, el admin siempre elige qué se aplica (100 %, proporcional a los días, valor específico o no aplica). Nunca se decide por defecto: sin elección no se importa nada.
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

## Facturación electrónica DIAN

Reglas decididas por el cliente, que no tiene contador; conviene que quien lleve su contabilidad las revise antes de producción. Hechas la Fase 0 (modelo de datos, IVA, numeración y borradores), la Fase 1 (XML UBL 2.1, CUFE y QR según el Anexo Técnico 1.9, Resolución 000165 de 2023), la Fase 2a (cédula cifrada y firma XAdES-EPES), la Fase 2b (envío y consulta del estado; set de pruebas de la DIAN superado), la Fase 2c (Inngest: factura automática de cada pago y barrido cada hora) y la Fase 3 (notas crédito y factura al aplicar un saldo a favor de rebaja; falta probar una nota crédito contra la DIAN y anular la factura de aplicación cuando se revierte el pago original). Falta el PDF y envío al residente (Fase 4).

- El emisor (el cliente) factura al residente de cada lote. Todos los valores llevan el IVA INCLUIDO. La tarifa (hoy 19 %) es un parámetro por proyecto con fecha de vigencia (`vat_rates`), nunca fija en el código.
- Datos fiscales del emisor (los del RUT) en `src/config/fiscal.ts`, junto a la marca. Sin datos completos no se crea ningún borrador ni XML.
- Variables `DIAN_*` (ambiente `habilitacion` | `produccion`, software, PIN, set de pruebas, claves técnicas, certificado) validadas con Zod solo en `src/server/invoicing/dian-env.ts`. En habilitación se usa `DIAN_TEST_TECHNICAL_KEY`; en producción, `DIAN_TECHNICAL_KEY`. Nunca van en la base, en logs ni en errores (los errores nombran la variable, no su valor).
- El XML sigue el Anexo Técnico vigente sin inventar elementos, códigos ni listas.
- Cédula del residente: se guarda cifrada en la base (AES-256-GCM, con la llave en la variable de entorno `PII_ENCRYPTION_KEY`), además del hash y los últimos 4 dígitos que usa el ingreso. Solo la descifra el código de facturación, nunca aparece en logs, errores ni respuestas al cliente, y cada uso queda en `audit_log` sin el valor. Si falta, la factura no se genera y se alerta a la administración, sin bloquear pagos.
- Factura por pago: cada pago aprobado genera una sola factura con exactamente lo que ese pago imputa (primero intereses de mora y luego capital, desde la cuota más antigua): intereses, cuotas ordinarias, extraordinarias y multas, cada línea con su periodo de origen. No hay factura mensual ni factura de intereses aparte. Las cuotas no pagadas no se facturan. Nada se factura dos veces.
- Saldo a favor: el que nace de pagar de más se factura en el mismo pago, en una línea «Anticipo cuota de administración», y cuando después se aplica a una cuota no genera otra factura. El que nace de una rebaja ya tuvo su nota crédito: cuando se aplica a una cuota, se emite en ese momento una factura por lo aplicado.
- Forma de pago contado y medio de pago PSE, salvo en la factura por aplicar un saldo a favor de rebaja, que lleva el código del anexo para «Instrumento no definido» porque no entra dinero. La fecha de emisión se fija al firmar y el vencimiento es ese mismo día.
- La transacción del pago solo deja una solicitud de factura pendiente (`invoice_requests`); otra transacción crea la factura.
- Pago revertido ya facturado: se emite automáticamente una nota crédito por el total de esa factura y la deuda del lote vuelve a quedar pendiente. Si una rebaja de ese pago dejó un saldo a favor que ya se aplicó y se facturó, se emite también una nota crédito de anulación por cada factura de aplicación afectada, y esas cuotas vuelven a deberse.
- Devolución de un saldo a favor ya facturado como anticipo: nota crédito parcial por lo devuelto, sobre la línea de anticipo.
- Rebaja de algo ya pagado y facturado (cuota corregida o multa anulada): el admin crea desde el panel una nota crédito parcial, con motivo obligatorio. Lo pagado de más queda como saldo a favor del lote.
- Notas débito: por ahora no se usan. Un cobro adicional sale en el siguiente pago.
- Códigos de los conceptos: propios (estándar 999), por ejemplo `KP-CUOTA-ORD`. No se usa UNSPSC.
- Residente como consumidor final: responsabilidad `R-99-PN` y tributo `ZZ` «No aplica».
- Separación del IVA: base = valor / (1 + tarifa) con precisión decimal exacta, redondeada al peso más cercano (mitad hacia arriba); IVA = valor − base. El valor nunca cambia.
- Numeración de la resolución DIAN con `SELECT … FOR UPDATE` dentro de la transacción de la factura, sin huecos. Error si el rango se agota o la resolución venció.
- Un fallo de facturación (rango ausente, agotado o vencido, datos fiscales incompletos) NUNCA impide ni deshace el registro de un pago: se guarda el error, se suman los intentos y se alerta a la administración.
- Facturas, notas crédito y envíos a la DIAN son inmutables: en facturas y notas solo cambian el estado DIAN, el CUFE/CUDE y las fechas de emisión y vencimiento, que se fijan una sola vez al firmar.

## Multi-proyecto y seguridad

- Toda tabla de negocio tiene `project_id`, y toda consulta filtra por él. Nunca confíes en un `project_id` que llegue del cliente: tómalo de la sesión (en el ingreso, valida en el servidor que el proyecto elegido exista y esté activo).
- Roles: `superadmin`, `admin`, `consejo` (solo lectura), `contador` (solo lectura y exportación), `residente`.
- Admin, consejo y contador pueden tener acceso a uno o varios proyectos, con el mismo rol en todos. El superadmin elige los proyectos al invitar o editar al usuario.
- Verifica permisos en el servidor en cada server action y route handler.
- Ley 1581 (Habeas Data): solo los datos mínimos, autorización registrada y nada de cédulas, teléfonos ni tokens en los logs.
- Secretos solo en variables de entorno. Nunca los subas al repositorio.

## Secciones del software (sin módulos ni planes)

Kopro no se vende por suscripción ni por módulos: es un software para un cliente único que compra el producto completo y se entrega por versiones. No hay módulos activables por proyecto, feature flags comerciales ni textos de venta como "Disponible en el plan completo" u "Opción 2".

Las secciones son solo partes de la navegación. Las que aún no están habilitadas se ven en el menú como bloqueadas con un texto neutro ("Próximamente") y sus rutas, acciones y tareas en segundo plano también se bloquean en el servidor, aunque su código ya exista. Cada sección se habilita en un único sitio del código y solo cuando el usuario lo pida; no hay interruptor en el panel ni variable de entorno para hacerlo. Ese sitio es `SECTION_GATES` en `src/config/sections.ts` (`status` y `built`). Una sección con código (`built: true`) aún bloqueada solo se abre en la vista previa local (`pnpm dev`, fuera de Vercel y con la base local), con el texto «Próximamente · solo en local»; la app compilada nunca la abre.

- Versión 1 (en desarrollo): ingreso del residente, saldo, pago PSE, comprobante automático, panel de pagos, exportación contable a Excel.
- Próximas secciones: recordatorios, estado de cuenta, mora, acuerdos de pago, paz y salvo, reservas, PQR, circulares, portería, asambleas y mantenimiento.
- Paz y salvo: se emite si el lote tiene residente y no debe nada hoy (`America/Bogota`): ninguna cuota ordinaria, extraordinaria ni multa con vencimiento de hoy o anterior tiene capital o mora pendientes. Una cuota que ya se puede pagar pero aún no vence no lo impide, y un saldo a favor no compensa una deuda. Vale hasta el día anterior al próximo vencimiento de la cuota ordinaria, incluido, aunque esa cuota aún no se haya generado: el día 1, con la cuota sin pagar, ya no hay paz y salvo, aunque no haya mora hasta el día 6. Si falta el IBC, no se emite. El firmante (nombre, cargo e imagen PNG de la firma) se configura por proyecto en el panel, nunca en el código; sin él no se emite. Si ya hay uno vigente del mismo lote, residente y firmante, se devuelve ese. Solo se vuelve a descargar si está vigente y el lote sigue sin deber nada.
- Reservas (hechas, con cobro): el admin crea desde el panel las zonas que se pueden reservar y fija las condiciones de cada una. Puede activarlas, desactivarlas y ponerlas en mantenimiento durante un tiempo, con un motivo. El residente solo puede reservar lo que el admin permite. Cambiar una zona o su precio no afecta las reservas ya hechas. Rechazar, cancelar desde el panel y cerrar por mantenimiento exigen un motivo que ve el residente. El residente nunca ve quién hizo una reserva ajena. Si deja el lote, el admin decide qué pasa con sus reservas futuras. Si la zona tiene costo, el residente paga el valor completo por PSE (IVA incluido): sin pago no hay reserva, y el horario queda apartado solo mientras paga. Si además requiere aprobación, primero aprueba el admin y después el residente tiene 24 horas para pagar, nunca más allá del inicio. El dinero de una reserva nunca se imputa a cuotas ni mora, ni queda como saldo a favor; una reserva sin pagar no es deuda. Cada pago de reserva tiene su comprobante y su factura (una línea `KP-RESERVA`). Un pago tardío o repetido siempre se registra; si la reserva no se puede confirmar, se devuelve todo. Si el residente cancela una reserva pagada dentro del plazo de la zona, se le devuelve todo; después del plazo, nada. Si la cancela la administración (también por mantenimiento), se devuelve siempre todo. La devolución se hace fuera de Kopro; el admin la registra y eso genera la nota crédito. Si Wompi revierte el pago, la reserva que no ha empezado se cancela, sin deuda ni doble nota crédito. No hay depósitos por daños.
- PQR: el residente envía peticiones, quejas y reclamos desde el portal, con fotos opcionales, y solo ve los suyos. El admin responde desde el panel y fija el plazo de respuesta en días calendario (15 al inicio); las que se pasan sin respuesta salen como «Vencida». Puede escribir notas internas que el residente no ve. Solo el admin cierra una PQR, y siempre después de haber respondido. Consejo y contador solo leen. Lo enviado y lo respondido no se edita ni se borra.
- Circulares: el admin publica comunicados con título, texto y un PDF opcional, para todo el proyecto o para las manzanas que elija. Se editan mientras son borrador; una vez publicados no cambian: se retiran con un motivo y se publica otro. El admin ve qué lotes los han leído. Por ahora solo se ven en el portal; los avisos de PQR y Circulares por correo y WhatsApp llegarán con Recordatorios.
- Mantenimiento: solo lo ve la administración. Las órdenes de trabajo llevan prioridad, encargado, fecha prevista, notas y fotos de antes y después. Terminar una exige decir qué se hizo; cancelarla, un motivo; una cerrada no se reabre. En los preventivos el admin fija la frecuencia y Kopro crea la orden solo; si la anterior sigue abierta, no crea otra, y las fechas pasadas no se recuperan. Se puede crear una orden desde una PQR; el residente no la ve. No se registran costos.
- Portería: la usará el vigilante de la entrada, con un rol propio (`portero`) que solo entra a esa sección. Aún no hay vigilante, pero lo habrá. El residente anuncia sus visitas en el portal; el portero registra entradas y salidas, y en las no anunciadas indica quién las autorizó. También registra y entrega los paquetes, que el residente ve en el portal. El portero ve el lote, el nombre y el teléfono del residente para poder llamarlo; nunca su cédula, correo, saldo ni pagos. No se pide la cédula de los visitantes; su nombre y su placa se borran a los 90 días.
- Acuerdos de pago: el admin edita todas las reglas desde el panel. El residente solo puede acordar dentro de esas reglas. Reglas provisionales, hasta que el cliente dé las suyas al abrir la sección: entra toda la deuda vencida con su mora, sin rebajas; mientras el residente cumpla, esa deuda no genera más mora; las cuotas nuevas se pagan aparte. Si incumple, pasados los días de gracia, el acuerdo termina, lo pagado se respeta y la mora se recalcula contando también los días del acuerdo. No necesita aprobación, salvo que el admin la active. No hay paz y salvo hasta cumplirlo.
- Recordatorios: por correo y por WhatsApp. El admin crea y edita varios recordatorios y configura todo desde el panel de esa sección. El cliente paga el costo de los recordatorios.
- Política de datos: hoy no menciona las fotos de PQR ni las visitas y paquetes de Portería. Se actualiza cuando se abra la versión completa al cliente, antes de habilitar esas secciones, y los residentes la aceptan de nuevo.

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
