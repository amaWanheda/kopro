/** Medios de la autorización de tratamiento de datos (Ley 1581). */
export const DATA_CONSENT_CHANNELS = ["portal", "paper", "email", "whatsapp", "phone"] as const;

export type DataConsentChannel = (typeof DATA_CONSENT_CHANNELS)[number];

export const DATA_CONSENT_CHANNEL_LABELS: Record<DataConsentChannel, string> = {
  /** Lo registra el propio residente al ingresar al portal. */
  portal: "Portal del residente",
  paper: "Formato físico firmado",
  email: "Correo electrónico",
  whatsapp: "WhatsApp",
  phone: "Llamada telefónica",
};
