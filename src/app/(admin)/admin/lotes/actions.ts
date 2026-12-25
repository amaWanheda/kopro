"use server";

import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { currentFeeChoiceSchema, extraFeeChoicesSchema } from "@/lib/current-fee";
import { expectedResidentSchema, lotResidentSchema, lotSchema, type LotInput } from "@/lib/validation/lot";
import { runProjectAction, runProjectQuery } from "@/server/admin-action";
import { getAuthEnv } from "@/server/auth/env";
import { UserError } from "@/server/errors";
import { importLotFile, reviewLotFile, type ImportError } from "@/server/lot-import";
import { searchResidents, type ResidentSearchResult, type SearchPage } from "@/server/residents";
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
 * Si el lote queda vendido sin residente, `input` trae el residente elegido
 * (existente o nuevo): se guarda con el lote en una sola transacción.
 */
export async function saveLotAction(
  projectId: unknown,
  lotId: unknown,
  input: unknown,
  accepted: unknown = [],
): Promise<ActionResult> {
  return runProjectAction("saveLot", WRITE_ROLES, projectId, async ({ db, session }) => {
    const id = z.uuid().nullable().parse(lotId);
    // Los errores del lote y los del residente se muestran juntos, cada uno en su campo.
    const lot = lotSchema.safeParse(input);
    const resident = lotResidentSchema.safeParse(input);
    if (!lot.success || !resident.success) {
      throw new z.ZodError([...(lot.error?.issues ?? []), ...(resident.error?.issues ?? [])]);
    }
    const options = {
      resident: resident.data,
      currentFee: currentFeeChoiceSchema.parse(input),
      extraFees: extraFeeChoicesSchema.parse(input),
      secret: getAuthEnv().DOCUMENT_HMAC_SECRET,
      now: new Date(),
    };
    if (id === null) await createLot(db, session, lot.data, options);
    else {
      await updateLot(db, session, id, lot.data, {
        ...options,
        expectedResidentId: expectedResidentSchema.parse(input).currentResidentId,
        accepted: acceptedSchema.parse(accepted),
      });
    }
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

/** Buscador de residentes del formulario: solo lectura, máximo 20, sin datos de la cédula salvo los últimos 4 dígitos. */
export async function searchResidentsAction(
  projectId: unknown,
  query: unknown,
): Promise<ActionResult<SearchPage<ResidentSearchResult>>> {
  return runProjectQuery("searchResidents", WRITE_ROLES, projectId, ({ db, session }) =>
    searchResidents(db, session, query),
  );
}

async function fileBytes(form: FormData): Promise<Uint8Array> {
  const file = form.get("file");
  if (!(file instanceof File)) throw new UserError("Elige un archivo.");
  return new Uint8Array(await file.arrayBuffer());
}

export type ImportPreview = {
  total: number;
  validCount: number;
  /** Filas marcadas como vendidas que entran como disponibles: no traen residente. */
  soldAsAvailable: number;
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
      soldAsAvailable: review.soldAsAvailable,
      errorCount: review.errors.length,
      valid: review.valid.slice(0, 50),
      errors: review.errors.slice(0, 500),
    };
  });
}

export async function confirmLotImportAction(
  projectId: unknown,
  form: FormData,
): Promise<ActionResult<{ imported: number; soldAsAvailable: number }>> {
  return runProjectAction("confirmLotImport", WRITE_ROLES, projectId, async ({ db, session }) => {
    const expected = z.coerce.number().int().min(0).parse(form.get("expectedValid"));
    return importLotFile(db, session, await fileBytes(form), expected);
  });
}
