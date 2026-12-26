"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { todayInBogota } from "@/lib/dates";
import { certificateSignerSchema, peaceLotIdSchema } from "@/lib/validation/peace-certificates";
import { runProjectAction } from "@/server/admin-action";
import { type IssuedCertificate, issueStaffCertificate, saveCertificateSigner } from "@/server/peace-certificates";
import { assertSectionAvailable } from "@/server/sections";
import { SIGNATURE_MAX_BYTES } from "@/server/signature-png";
import { UserError } from "@/server/errors";

/** Emite (o devuelve el vigente) el paz y salvo de un lote del proyecto de la sesión. */
export async function issueCertificateAction(renderedProjectId: unknown, lotId: unknown): Promise<ActionResult<IssuedCertificate>> {
  return runProjectAction("issuePeaceCertificate", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "paz-y-salvo");
    return issueStaffCertificate(db, session, peaceLotIdSchema.parse(lotId), todayInBogota());
  });
}

/** Firmante nuevo del proyecto: nombre, cargo e imagen PNG (validada por su contenido en el servidor). */
export async function saveSignerAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("saveCertificateSigner", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "paz-y-salvo");
    const input = certificateSignerSchema.parse({ name: data.get("name"), title: data.get("title") });
    const file = data.get("signature");
    if (!(file instanceof File) || file.size === 0) throw new UserError("Adjunta la imagen de la firma.", "signature");
    if (file.size > SIGNATURE_MAX_BYTES) throw new UserError("La firma pesa más de 200 KB.", "signature");
    await saveCertificateSigner(db, session, input, Buffer.from(await file.arrayBuffer()));
    return null;
  });
}
