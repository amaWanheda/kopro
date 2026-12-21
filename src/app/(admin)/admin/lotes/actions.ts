"use server";

import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { lotSchema, type LotInput } from "@/lib/validation/lot";
import { runProjectAction, runProjectQuery } from "@/server/admin-action";
import { UserError } from "@/server/errors";
import { importLotFile, reviewLotFile, type ImportError } from "@/server/lot-import";
import { createLot, updateLot } from "@/server/lots";

/** Crea (`lotId` null) o edita un lote. `projectId` solo se compara con la sesión. */
export async function saveLotAction(
  projectId: unknown,
  lotId: unknown,
  input: unknown,
): Promise<ActionResult> {
  return runProjectAction("saveLot", WRITE_ROLES, projectId, async ({ db, session }) => {
    const id = z.uuid().nullable().parse(lotId);
    const data = lotSchema.parse(input);
    if (id === null) await createLot(db, session, data);
    else await updateLot(db, session, id, data);
    return null;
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
