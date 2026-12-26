export const LOT_LOCATIONS = ["corner", "middle"] as const;
export type LotLocation = (typeof LOT_LOCATIONS)[number];
export const LOT_LOCATION_LABELS: Record<LotLocation, string> = {
  corner: "Esquinero",
  middle: "Medianero",
};

export const LOT_STATUSES = ["available", "sold"] as const;
export type LotStatus = (typeof LOT_STATUSES)[number];
export const LOT_STATUS_LABELS: Record<LotStatus, string> = {
  available: "Sin propietario",
  sold: "Con propietario",
};

export const RESIDENT_RELATIONS = ["owner", "tenant"] as const;
export type ResidentRelation = (typeof RESIDENT_RELATIONS)[number];
export const RESIDENT_RELATION_LABELS: Record<ResidentRelation, string> = {
  owner: "Propietario",
  tenant: "Arrendatario",
};

export const PAGE_SIZE = 25;
export const IMPORT_MAX_BYTES = 900 * 1024;
export const IMPORT_MAX_ROWS = 5000;
