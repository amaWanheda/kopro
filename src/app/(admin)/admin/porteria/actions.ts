"use server";

import { PORTERIA_WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import {
  gateDeliverySchema,
  gateDenialSchema,
  gateIdSchema,
  gatePackageSchema,
  gateReasonSchema,
  gateWalkInSchema,
} from "@/lib/validation/gate";
import { runProjectAction } from "@/server/admin-action";
import {
  deliverPackage,
  receivePackage,
  recordAnnouncedEntry,
  recordDenial,
  recordExit,
  recordWalkIn,
  returnPackage,
  voidVisit,
} from "@/server/gate";
import { assertSectionAvailable } from "@/server/sections";

/**
 * Acciones de Portería: superadmin, admin y portero (consejo solo lee; el
 * contador no entra). Proyecto y usuario salen de la sesión; el lote se comprueba
 * contra el proyecto de la sesión. La hora la pone el servidor. Los textos nunca
 * van a los logs: los errores se registran con `safeErrorDetail` (sin valores).
 */

const text = (data: FormData, name: string) => {
  const value = data.get(name);
  return typeof value === "string" ? value : undefined;
};

/** Entrada de una visita anunciada y vigente hoy. */
export async function recordEntryAction(renderedProjectId: unknown, announcementId: unknown): Promise<ActionResult> {
  return runProjectAction("recordGateEntry", PORTERIA_WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "porteria");
    await recordAnnouncedEntry(db, session, gateIdSchema.parse(announcementId));
    return null;
  });
}

/** Visita no anunciada: lote, tipo, nombre, placa opcional y quién la autorizó. */
export async function recordWalkInAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("recordGateWalkIn", PORTERIA_WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "porteria");
    const input = gateWalkInSchema.parse({
      lotId: text(data, "lotId"),
      kind: text(data, "kind"),
      visitorName: text(data, "visitorName"),
      plate: text(data, "plate"),
      authorizedBy: text(data, "authorizedBy"),
    });
    await recordWalkIn(db, session, input);
    return null;
  });
}

/** No se permitió el ingreso (de un anuncio o de alguien no anunciado), con un motivo. */
export async function recordDenialAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("recordGateDenial", PORTERIA_WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "porteria");
    const announcementId = text(data, "announcementId");
    const input = gateDenialSchema.parse(
      announcementId
        ? { announcementId, reason: text(data, "reason") }
        : {
            lotId: text(data, "lotId"),
            kind: text(data, "kind"),
            visitorName: text(data, "visitorName"),
            plate: text(data, "plate"),
            reason: text(data, "reason"),
          },
    );
    await recordDenial(db, session, input);
    return null;
  });
}

/** Salida de una visita: una sola vez. */
export async function recordExitAction(renderedProjectId: unknown, visitId: unknown): Promise<ActionResult> {
  return runProjectAction("recordGateExit", PORTERIA_WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "porteria");
    await recordExit(db, session, gateIdSchema.parse(visitId));
    return null;
  });
}

/** Anula un registro equivocado, con un motivo. */
export async function voidVisitAction(renderedProjectId: unknown, visitId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("voidGateVisit", PORTERIA_WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "porteria");
    const id = gateIdSchema.parse(visitId);
    const { reason } = gateReasonSchema.parse({ reason: text(data, "reason") });
    await voidVisit(db, session, id, reason);
    return null;
  });
}

/** Paquete para un lote con residente. */
export async function receivePackageAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("receiveGatePackage", PORTERIA_WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "porteria");
    const input = gatePackageSchema.parse({ lotId: text(data, "lotId"), description: text(data, "description"), carrier: text(data, "carrier") });
    await receivePackage(db, session, input);
    return null;
  });
}

/** Entrega del paquete, con el nombre de quien lo recibe. */
export async function deliverPackageAction(renderedProjectId: unknown, packageId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("deliverGatePackage", PORTERIA_WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "porteria");
    const id = gateIdSchema.parse(packageId);
    const { recipientName } = gateDeliverySchema.parse({ recipientName: text(data, "recipientName") });
    await deliverPackage(db, session, id, recipientName);
    return null;
  });
}

/** Devolución del paquete, con un motivo. */
export async function returnPackageAction(renderedProjectId: unknown, packageId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("returnGatePackage", PORTERIA_WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "porteria");
    const id = gateIdSchema.parse(packageId);
    const { reason } = gateReasonSchema.parse({ reason: text(data, "reason") });
    await returnPackage(db, session, id, reason);
    return null;
  });
}
