import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  foreignKey,
  index,
  int,
  mysqlTable,
  text,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { lots } from "./lots";
import { projects } from "./projects";
import { residents } from "./residents";
import { users } from "./users";

/** Imagen binaria (`mediumblob`, hasta 16 MB; la app limita a 200 KB). mysql2 la entrega como `Buffer`. */
const mediumBlob = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "mediumblob";
  },
});

/**
 * Firmante del paz y salvo de un proyecto: nombre, cargo e imagen PNG de la
 * firma. Inmutable: cada cambio es una fila nueva y la vigente es la última, para
 * que los certificados ya emitidos conserven la firma con que salieron.
 */
export const certificateSigners = mysqlTable(
  "certificate_signers",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    name: varchar("name", { length: 120 }).notNull(),
    title: varchar("title", { length: 120 }).notNull(),
    /** PNG validado por su contenido en el servidor. Nunca sale por una URL pública. */
    signaturePng: mediumBlob("signature_png").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("certificate_signers_project_id_unique").on(t.projectId, t.id),
    index("certificate_signers_project_created_idx").on(t.projectId, t.createdAt),
    check("certificate_signers_name_not_empty", sql`length(trim(${t.name})) > 0`),
    check("certificate_signers_title_not_empty", sql`length(trim(${t.title})) > 0`),
    check("certificate_signers_png_size", sql`length(${t.signaturePng}) between 8 and 204800`),
  ],
);

/**
 * Certificado de paz y salvo emitido. Consecutivo por proyecto, sin huecos
 * (se numera con el proyecto bloqueado). Guarda copia del nombre del residente,
 * la manzana y el lote al emitirlo. Lo emite un usuario del panel o el residente
 * desde el portal: exactamente uno de los dos. Inmutable.
 */
export const peaceCertificates = mysqlTable(
  "peace_certificates",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    number: int("number").notNull(),
    lotId: uuid("lot_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    signerId: uuid("signer_id").notNull(),
    /** Día de emisión en Bogotá. */
    issuedOn: date("issued_on", { mode: "string" }).notNull(),
    /** Último día de vigencia (incluido): el día anterior al próximo vencimiento de la cuota ordinaria. Puede ser el mismo día de emisión. */
    validUntil: date("valid_until", { mode: "string" }).notNull(),
    residentName: text("resident_name").notNull(),
    blockNumber: varchar("block_number", { length: 5 }).notNull(),
    lotNumber: varchar("lot_number", { length: 5 }).notNull(),
    issuedByUserId: uuid("issued_by_user_id").references(() => users.id),
    issuedByResidentId: uuid("issued_by_resident_id"),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("peace_certificates_project_number_unique").on(t.projectId, t.number),
    index("peace_certificates_lot_idx").on(t.projectId, t.lotId, t.residentId, t.validUntil),
    foreignKey({
      name: "peace_certificates_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "peace_certificates_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    foreignKey({
      name: "peace_certificates_signer_fk",
      columns: [t.projectId, t.signerId],
      foreignColumns: [certificateSigners.projectId, certificateSigners.id],
    }),
    foreignKey({
      name: "peace_certificates_issuer_resident_fk",
      columns: [t.projectId, t.issuedByResidentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    check("peace_certificates_number_positive", sql`${t.number} > 0`),
    check("peace_certificates_validity", sql`${t.validUntil} >= ${t.issuedOn}`),
    check(
      "peace_certificates_single_issuer",
      sql`(${t.issuedByUserId} is null) <> (${t.issuedByResidentId} is null)`,
    ),
    check("peace_certificates_resident_name_not_empty", sql`length(trim(${t.residentName})) > 0`),
    // Mismo formato que `lots`.
    check("peace_certificates_block_number_format", sql`${t.blockNumber} regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'`),
    check("peace_certificates_lot_number_format", sql`${t.lotNumber} regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'`),
  ],
);
