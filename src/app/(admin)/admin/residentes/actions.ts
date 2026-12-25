"use server";

import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { currentFeeChoiceSchema, extraFeeChoicesSchema } from "@/lib/current-fee";
import {
  createResidentSchema,
  reactivateResidentSchema,
  updateResidentSchema,
} from "@/lib/validation/resident";
import { runProjectAction, runProjectQuery } from "@/server/admin-action";
import { documentLast4 } from "@/server/auth/crypto";
import { todayInBogota } from "@/lib/dates";
import { getAuthEnv } from "@/server/auth/env";
import { UserError } from "@/server/errors";
import {
  countLots,
  importResidentFile,
  reviewResidentFile,
  type ImportError,
} from "@/server/resident-import";
import {
  createResident,
  deleteResident,
  previewResidentDeletion,
  previewResidentUpdate,
  reactivateResident,
  RELEASE_NOTICE,
  searchFreeLots,
  type FreeLot,
  type SearchPage,
  updateResident,
  type ResidentDeletionPreview,
} from "@/server/residents";
import type { ReviewNotice } from "@/lib/review-notice";

/**
 * Crea (`residentId` null) o edita un residente. `projectId` solo se compara con la sesión.
 * `accepted`: avisos que la persona confirmó; el servidor vuelve a revisar los lotes que deja.
 */
export async function saveResidentAction(
  projectId: unknown,
  residentId: unknown,
  input: unknown,
  accepted: unknown = [],
): Promise<ActionResult> {
  return runProjectAction("saveResident", WRITE_ROLES, projectId, async ({ db, session }) => {
    const deps = { db, session, secret: getAuthEnv().DOCUMENT_HMAC_SECRET, now: new Date() };
    const id = z.uuid().nullable().parse(residentId);
    // Cuota del mes en curso de los lotes nuevos, si el mes ya está generado (el servidor decide si hace falta).
    const currentFee = currentFeeChoiceSchema.parse(input);
    const extraFees = extraFeeChoicesSchema.parse(input);
    if (id === null) await createResident(deps, createResidentSchema.parse(input), currentFee, extraFees);
    else {
      const confirmed = z.array(z.literal(RELEASE_NOTICE)).max(1).parse(accepted);
      await updateResident(deps, id, updateResidentSchema.parse(input), currentFee, confirmed, extraFees);
    }
    return null;
  });
}

/** Buscador de lotes sin residente del formulario: solo lectura, máximo 20. */
export async function searchFreeLotsAction(projectId: unknown, query: unknown): Promise<ActionResult<SearchPage<FreeLot>>> {
  return runProjectQuery("searchFreeLots", WRITE_ROLES, projectId, ({ db, session }) =>
    searchFreeLots(db, session, query),
  );
}

/** Avisos de una edición, sin guardar nada: los lotes que pasarán a disponible y su saldo. */
export async function previewResidentUpdateAction(
  projectId: unknown,
  residentId: unknown,
  input: unknown,
): Promise<ActionResult<ReviewNotice[]>> {
  return runProjectQuery("previewResidentUpdate", WRITE_ROLES, projectId, async ({ db, session }) =>
    previewResidentUpdate(db, session, z.uuid().parse(residentId), updateResidentSchema.parse(input), todayInBogota()),
  );
}

async function fileBytes(form: FormData): Promise<Uint8Array> {
  const file = form.get("file");
  if (!(file instanceof File)) throw new UserError("Elige un archivo.");
  return new Uint8Array(await file.arrayBuffer());
}

/** Lo que la vista previa muestra de cada residente: la cédula, solo enmascarada. */
export type ResidentImportPreview = {
  total: number;
  residentCount: number;
  lotCount: number;
  errorCount: number;
  /** Día de la revisión (Colombia), para calcular la proporcional. */
  today: string;
  /** Huella de las cuotas que vio la revisión: se devuelve al importar. */
  feesToken: string;
  /** Cuota ordinaria del mes en curso ya generada, o null. */
  currentFee: { period: string; amount: number } | null;
  /** Lotes sin decidir de la ordinaria del mes (celda vacía y sin la cuota). */
  currentFeePending: number;
  /** Extraordinarias del mes en curso, con los lotes sin decidir de cada una. */
  currentExtraFees: { id: string; period: string; amount: number; note: string; pendingLots: number }[];
  residents: {
    fullName: string;
    documentLast4: string;
    phone: string | null;
    email: string | null;
    lots: string[];
  }[];
  errors: ImportError[];
};

export async function previewResidentImportAction(
  projectId: unknown,
  form: FormData,
): Promise<ActionResult<ResidentImportPreview>> {
  return runProjectQuery("previewResidentImport", WRITE_ROLES, projectId, async ({ db, session }) => {
    const secret = getAuthEnv().DOCUMENT_HMAC_SECRET;
    const review = await reviewResidentFile({ db, session, secret }, await fileBytes(form));
    return {
      total: review.total,
      residentCount: review.residents.length,
      lotCount: countLots(review),
      errorCount: review.errors.length,
      today: review.today,
      feesToken: review.feesToken,
      currentFee: review.currentFee ? { period: review.currentFee.period, amount: review.currentFee.amount } : null,
      currentFeePending: review.currentFeePending,
      currentExtraFees: review.currentExtraFees.map((e) => ({
        id: e.id,
        period: e.period,
        amount: e.amount,
        note: e.note,
        pendingLots: e.pendingLots,
      })),
      residents: review.residents.slice(0, 50).map((r) => ({
        fullName: r.fullName,
        documentLast4: documentLast4(r.cedula),
        phone: r.phone,
        email: r.email,
        lots: r.lots.map((l) => `Mz ${l.blockNumber} · Lt ${l.lotNumber}`),
      })),
      errors: review.errors.slice(0, 500),
    };
  });
}

export async function confirmResidentImportAction(
  projectId: unknown,
  form: FormData,
): Promise<ActionResult<{ residents: number; lots: number }>> {
  return runProjectAction("confirmResidentImport", WRITE_ROLES, projectId, async ({ db, session }) => {
    const count = z.coerce.number().int().min(0);
    const expected = {
      residents: count.parse(form.get("residents")),
      lots: count.parse(form.get("lots")),
      feesToken: z.string().regex(/^[0-9a-f]{64}$/, "Vuelve a revisar el archivo.").parse(form.get("feesToken")),
    };
    // Elección de la pantalla para los lotes sin decidir: los mismos campos que el formulario de Residentes.
    const fields = Object.fromEntries(form);
    const choices = {
      ordinary: currentFeeChoiceSchema.parse(fields),
      extraordinary: extraFeeChoicesSchema.parse(fields),
    };
    const secret = getAuthEnv().DOCUMENT_HMAC_SECRET;
    return importResidentFile({ db, session, secret }, await fileBytes(form), expected, choices);
  });
}

/** Lotes que quedarán disponibles y sus saldos, para el diálogo de confirmación. */
export async function previewResidentDeletionAction(
  projectId: unknown,
  residentId: unknown,
): Promise<ActionResult<ResidentDeletionPreview>> {
  // Solo lee: si refrescara la página, la tabla se volvería a montar y cerraría el diálogo.
  return runProjectQuery("previewResidentDeletion", WRITE_ROLES, projectId, async ({ db, session }) =>
    previewResidentDeletion(db, session, z.uuid().parse(residentId), todayInBogota()),
  );
}

/** Baja lógica del residente: sus lotes quedan disponibles. */
export async function deleteResidentAction(
  projectId: unknown,
  residentId: unknown,
): Promise<ActionResult<{ releasedLots: number }>> {
  return runProjectAction("deleteResident", WRITE_ROLES, projectId, async ({ db, session }) =>
    deleteResident({ db, session, now: new Date() }, z.uuid().parse(residentId)),
  );
}

/** Reactiva a un residente dado de baja con al menos un lote disponible. */
export async function reactivateResidentAction(
  projectId: unknown,
  residentId: unknown,
  input: unknown,
): Promise<ActionResult> {
  return runProjectAction("reactivateResident", WRITE_ROLES, projectId, async ({ db, session }) => {
    const { lots } = reactivateResidentSchema.parse(input);
    const currentFee = currentFeeChoiceSchema.parse(input);
    const extraFees = extraFeeChoicesSchema.parse(input);
    await reactivateResident({ db, session, now: new Date() }, z.uuid().parse(residentId), lots, currentFee, extraFees);
    return null;
  });
}
