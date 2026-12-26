import { z } from "zod";

import { brand, formatPhone } from "./brand";

/**
 * Política de tratamiento de datos personales (Ley 1581 de 2012) del cliente.
 * Es configuración por cliente, como `fiscal.ts`: los datos de la empresa salen
 * de `brand`, nunca escritos otra vez, y ningún componente lleva texto legal.
 *
 * IMPORTANTE: si el texto cambia después de publicado, sube `version`. Así cambia
 * la versión de la autorización (`DATA_CONSENT_VERSION` en `auth.ts`) y cada
 * residente vuelve a ver la pantalla de autorización en su siguiente ingreso.
 */

/** Ruta pública de la política. */
export const DATA_POLICY_PATH = "/tratamiento-de-datos";

const text = z.string().trim().min(1);

const blockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("paragraph"), text }),
  z.object({
    type: z.literal("list"),
    items: z.array(z.object({ label: text.optional(), text })).min(1),
  }),
]);

export const dataPolicySchema = z.object({
  /** Versión del texto: súbela cuando cambie (p. ej. `v2`). */
  version: z.string().regex(/^v\d+$/, "La versión es v seguida de un número (v1, v2…)."),
  /** Fecha desde la que rige (`YYYY-MM-DD`); null mientras sea un borrador sin aprobar. */
  effectiveFrom: z.iso.date("La fecha de vigencia es YYYY-MM-DD.").nullable(),
  /** Área que atiende las consultas y los reclamos de los titulares. */
  contactArea: text,
  /** Texto de la casilla de autorización; `linkText` enlaza a la política. */
  authorization: z.object({ before: text, linkText: text, after: text }),
  sections: z.array(z.object({ title: text, blocks: z.array(blockSchema).min(1) })).min(1),
});

export type DataPolicy = z.infer<typeof dataPolicySchema>;
export type DataPolicyBlock = DataPolicy["sections"][number]["blocks"][number];

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

/**
 * `2027-01-01` → `1 de enero de 2027`. Se lee el texto tal cual, sin pasar por
 * `Date`: así ninguna zona horaria corre la fecha un día.
 */
export function formatPolicyDate(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return `${date} de ${MONTHS[(month ?? 1) - 1]} de ${year}`;
}

const VERSION = "v1";
const EFFECTIVE_FROM: string | null = "2027-01-01";
const CONTACT_AREA = "área de Administración";

const { legalName, nit, contact } = brand;
const { street, city, department, country } = contact.address;
const phone = formatPhone(contact.phone);
const email = contact.email;

const validity = EFFECTIVE_FROM
  ? `Esta política rige desde el ${formatPolicyDate(EFFECTIVE_FROM)}. Versión ${VERSION}.`
  : `Esta política es un borrador pendiente de aprobación. Versión ${VERSION}.`;

export const dataPolicy: DataPolicy = dataPolicySchema.parse({
  version: VERSION,
  effectiveFrom: EFFECTIVE_FROM,
  contactArea: CONTACT_AREA,
  authorization: {
    before: `Autorizo a ${legalName} a tratar mis datos personales para administrar mi lote, mis pagos y mis facturas, y para comunicarse conmigo, según la`,
    linkText: "Política de tratamiento de datos personales",
    after: ". Sé que puedo consultar o corregir mis datos, pedir que los eliminen y revocar esta autorización.",
  },
  sections: [
    {
      title: "1. Quién es responsable de tus datos",
      blocks: [
        {
          type: "paragraph",
          text: `${legalName}, NIT ${nit}, decide cómo se usan los datos personales que tratamos en este portal y responde por ellos.`,
        },
        {
          type: "list",
          items: [
            { label: "Domicilio:", text: `${city}, ${department}, ${country}` },
            { label: "Dirección:", text: street },
            { label: "Correo:", text: email },
            { label: "Teléfono:", text: phone },
          ],
        },
      ],
    },
    {
      title: "2. Qué datos tratamos",
      blocks: [
        { type: "paragraph", text: "Solo pedimos los datos necesarios para administrar tu lote." },
        {
          type: "list",
          items: [
            {
              label: "Identificación:",
              text: "nombre completo y número de cédula. La cédula se guarda cifrada.",
            },
            { label: "Contacto:", text: "celular y correo electrónico, si nos los das." },
            { label: "Tu lote:", text: "proyecto, manzana, lote y si eres propietario o arrendatario." },
            {
              label: "Cuenta:",
              text: "cuotas, intereses, multas, ajustes, pagos, saldos a favor, comprobantes, facturas y notas crédito.",
            },
            {
              label: "Uso del portal:",
              text: "fecha de ingreso, sesión abierta y registro de las acciones sobre tus datos y tu cuenta.",
            },
            { label: "Autorización:", text: "fecha, medio y versión del texto que aceptaste." },
          ],
        },
        {
          type: "paragraph",
          text: "De los usuarios de la administración tratamos nombre, correo, rol, contraseña protegida, sesiones y registro de acciones, para darles acceso y proteger el sistema.",
        },
        {
          type: "paragraph",
          text: "Estos datos los entregas tú o los registra la administración. No pedimos datos sensibles, como los de salud, religión o biometría. Si nos escribes, no los incluyas.",
        },
        {
          type: "paragraph",
          text: "El portal no está dirigido a menores de edad. Si un menor es titular de un lote, actúa por medio de su representante legal, y sus datos se tratan respetando su interés superior y sus derechos.",
        },
      ],
    },
    {
      title: "3. Para qué los usamos",
      blocks: [
        {
          type: "list",
          items: [
            { text: "Verificar tu identidad y darte acceso al portal." },
            { text: "Administrar tu lote y calcular cuotas, intereses, multas y saldos." },
            { text: "Registrar tus pagos y entregarte comprobantes." },
            {
              text: "Expedir las facturas y notas crédito electrónicas, y cumplir obligaciones contables, tributarias y legales.",
            },
            {
              text: "Comunicarnos contigo por correo, teléfono, mensaje de texto o WhatsApp sobre tu lote, tus pagos y la administración del proyecto, incluidos los recordatorios de pago.",
            },
            { text: "Atender tus consultas y reclamos." },
            { text: "Proteger el portal, prevenir accesos no autorizados y corregir fallas." },
          ],
        },
        {
          type: "paragraph",
          text: "No vendemos tus datos ni los usamos para enviarte publicidad. Si queremos usarlos para algo distinto, primero te pediremos una nueva autorización.",
        },
      ],
    },
    {
      title: "4. Con quién los compartimos",
      blocks: [
        {
          type: "list",
          items: [
            {
              label: "DIAN:",
              text: "recibe las facturas y notas crédito electrónicas, con tu nombre, tu cédula y el detalle de lo facturado. Las notas crédito pueden llevar también tu correo.",
            },
            {
              label: "Wompi:",
              text: "procesa los pagos por PSE. Le enviamos la referencia y el valor del pago, no tu nombre ni tu cédula. Los datos que escribas en su página los trata Wompi según su propia política.",
            },
            {
              label: "Proveedores de tecnología:",
              text: "alojan el portal y la base de datos, ejecutan tareas automáticas, detectan errores y envían mensajes. Solo pueden usar los datos para prestarnos ese servicio y deben mantenerlos seguros y confidenciales.",
            },
            { label: "Autoridades:", text: "cuando la ley o una orden judicial lo exija." },
          ],
        },
        {
          type: "paragraph",
          text: "Algunos proveedores pueden tener servidores fuera de Colombia. En ese caso cumplimos las reglas colombianas sobre envío internacional de datos.",
        },
        {
          type: "paragraph",
          text: "Dentro de la empresa, solo acceden las personas que lo necesitan para su trabajo. Los usuarios autorizados del consejo y de contabilidad consultan la información de los proyectos que tienen asignados.",
        },
      ],
    },
    {
      title: "5. Cómo los protegemos",
      blocks: [
        {
          type: "paragraph",
          text: "Usamos conexiones cifradas, permisos por rol y por proyecto, límites a los intentos de ingreso y un registro de las acciones sobre datos personales y dinero.",
        },
        {
          type: "paragraph",
          text: "El portal usa solo las cookies necesarias para mantener tu sesión y recordar el último proyecto que elegiste. No usamos cookies de publicidad.",
        },
      ],
    },
    {
      title: "6. Cuánto tiempo los conservamos",
      blocks: [
        {
          type: "paragraph",
          text: "Conservamos tus datos mientras tengas relación con un lote que administramos y, después, durante los plazos que exige la ley. Los soportes contables y las facturas se conservan diez años desde la fecha del último asiento, documento o comprobante.",
        },
        {
          type: "paragraph",
          text: "Vencidos esos plazos, los datos se eliminan o se dejan sin identificar a la persona. La base de datos estará vigente mientras administremos los proyectos y se cumplan esos plazos.",
        },
      ],
    },
    {
      title: "7. Tus derechos",
      blocks: [
        {
          type: "list",
          items: [
            { text: "Conocer, actualizar y corregir tus datos." },
            { text: "Pedir prueba de la autorización que nos diste." },
            { text: "Saber qué uso les hemos dado a tus datos." },
            {
              text: "Revocar la autorización o pedir que eliminemos tus datos, cuando no haya una obligación legal o contractual de conservarlos.",
            },
            {
              text: "Consultar gratis tus datos al menos una vez al mes y cada vez que esta política tenga cambios sustanciales.",
            },
            {
              text: "Presentar una queja ante la Superintendencia de Industria y Comercio (SIC), después de haber hecho la consulta o el reclamo ante nosotros.",
            },
          ],
        },
        {
          type: "paragraph",
          text: "Puedes ejercerlos tú, tus herederos, tu representante o tu apoderado, acreditando su calidad.",
        },
      ],
    },
    {
      title: "8. Cómo hacer una consulta o un reclamo",
      blocks: [
        {
          type: "paragraph",
          text: `El ${CONTACT_AREA} atiende las solicitudes. Escribe a ${email} o a la dirección ${street}, ${city}, ${department}. Para orientación, llama al ${phone}.`,
        },
        {
          type: "paragraph",
          text: "Incluye tu nombre, tu número de cédula, lo que solicitas, los hechos, un dato de contacto para responderte y los documentos que quieras aportar.",
        },
        {
          type: "list",
          items: [
            {
              label: "Consultas:",
              text: "respondemos en máximo 10 días hábiles. Si no alcanzamos, te explicamos el motivo y respondemos en máximo 5 días hábiles más.",
            },
            {
              label: "Reclamos",
              text: "para corregir, actualizar o eliminar datos, o para revocar la autorización: respondemos en máximo 15 días hábiles, contados desde el día siguiente a recibirlos. Si no alcanzamos, te explicamos el motivo y respondemos en máximo 8 días hábiles más.",
            },
            {
              label: "Reclamos incompletos:",
              text: "te pedimos lo que falte dentro de los 5 días siguientes. Si pasan dos meses sin que lo completes, entendemos que desististe.",
            },
          ],
        },
        {
          type: "paragraph",
          text: "Mientras se resuelve un reclamo completo, lo marcamos como «reclamo en trámite» en máximo 2 días hábiles.",
        },
      ],
    },
    {
      title: "9. Cambios y vigencia",
      blocks: [
        {
          type: "paragraph",
          text: "Si cambia el responsable o la finalidad del tratamiento, te lo informaremos antes de aplicar el cambio o, a más tardar, en ese momento. Si cambia la finalidad, te pediremos una nueva autorización.",
        },
        { type: "paragraph", text: validity },
        {
          type: "paragraph",
          text: "Esta política se rige por la Ley 1581 de 2012 y el Decreto 1074 de 2015, que compila el Decreto 1377 de 2013.",
        },
      ],
    },
  ],
});
