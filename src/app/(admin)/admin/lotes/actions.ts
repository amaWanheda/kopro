"use server";

import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { lotSchema, type LotInput } from "@/lib/validation/lot";
import { runProjectAction, runProjectQuery } from "@/server/admin-action";
import { UserError } from "@/server/errors";
import { importLotFile, reviewLotFile, type ImportError } from "@/server/lot-import";
import {
  createLot,
  LOT_UPDATE_WARNING_KINDS,
  previewLotUpdate,
  updateLot,
  type LotUpdateWarning,
} from "@/server/lots";

const acceptedSchema = z.array(z.enum(LOT_UPDATE_WARNING_KINDS)).max(LOT_UPDATE_WARNING_KINDS.length);

/**
 * Crea (`lotId` null) o edita un lote. `projectId` solo se compara con la sesión.
 * `accepted`: avisos que la persona confirmó; el servidor los vuelve a calcular.
 */
export async function saveLotAction(
  projectId: unknown,
  lotId: unknown,
  input: unknown,
  accepted: unknown = [],
): Promise<ActionResult> {
  return runProjectAction("saveLot", WRITE_ROLES, projectId, async ({ db, session }) => {
    const id = z.uuid().nullable().parse(lotId);
    const data = lotSchema.parse(input);
    if (id === null) await createLot(db, session, data);
    else await updateLot(db, session, id, data, { accepted: acceptedSchema.parse(accepted) });
    return null;
  });
}

/** Avisos de una edición, sin guardar nada. Si la edición está bloqueada, devuelve ese error. */
export async function previewLotUpdateAction(
  projectId: unknown,
  lotId: unknown,
  input: unknown,
): Promise<ActionResult<LotUpdateWarning[]>> {
  return runProjectQuery("previewLotUpdate", WRITE_ROLES, projectId, async ({ db, session }) => {
    const id = z.uuid().parse(lotId);
    return previewLotUpdate(db, session, id, lotSchema.parse(input));
  });
}

async function fileBytes(form: FormData): Promise<Uint8Array> {
  const file = form.get("file");
  if (!(file instanceof File)) throw new UserError("Elige un archivo.");
  return new Uint8Array(await file.arrayBuffer());
}

export type ImportPreview = {
  total: number;
  validCount: number;
  errorCount: number;
  /** Primeras filas válidas y primeros errores, para mostrar. */
  valid: LotInput[];
  errors: ImportError[];
};

export async function previewLotImportAction(
  projectId: unknown,
  form: FormData,
): Promise<ActionResult<ImportPreview>> {
  return runProjectQuery("previewLotImport", WRITE_ROLES, projectId, async ({ db, session }) => {
    const review = await reviewLotFile(db, session, await fileBytes(form));
    return {
      total: review.total,
      validCount: review.valid.length,
      errorCount: review.errors.length,
      valid: review.valid.slice(0, 50),
      errors: review.errors.slice(0, 500),
    };
  });
}

export async function confirmLotImportAction(
  projectId: unknown,
  form: FormData,
): Promise<ActionResult<{ imported: number }>> {
  return runProjectAction("confirmLotImport", WRITE_ROLES, projectId, async ({ db, session }) => {
    const expected = z.coerce.number().int().min(0).parse(form.get("expectedValid"));
    return { imported: await importLotFile(db, session, await fileBytes(form), expected) };
  });
}
