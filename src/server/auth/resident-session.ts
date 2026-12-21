import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";

import { RESIDENT_LOGIN_PATH } from "@/config/auth";
import { getDb } from "@/db/client";
import { lotResidents, lots, projects, residents } from "@/db/schema";
import type { Session } from "@/server/session";

import { createSupabaseServerClient } from "./supabase";
import type { Db } from "./types";

export type ResidentSession = Session & {
  role: "residente";
  projectId: string;
  authUserId: string;
  residentId: string;
  lotId: string;
  /** `Manzana 4 · Lote 12` */
  lotLabel: string;
};

const claimsSchema = z.object({
  sub: z.uuid(),
  app_metadata: z.object({
    role: z.literal("residente"),
    project_id: z.uuid(),
    lot_id: z.uuid(),
  }),
});

export function lotLabel(blockNumber: string, lotNumber: string): string {
  return `Manzana ${blockNumber} · Lote ${lotNumber}`;
}

/**
 * Sesión del residente. El JWT (verificado por `getClaims`) aporta quién es y
 * el proyecto y el lote con los que ingresó, que solo escribe el servidor.
 */
export async function getResidentSession(): Promise<ResidentSession | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data) return null;

  const claims = claimsSchema.safeParse(data.claims);
  if (!claims.success) return null;

  return findResidentSession(getDb(), {
    authUserId: claims.data.sub,
    projectId: claims.data.app_metadata.project_id,
    lotId: claims.data.app_metadata.lot_id,
  });
}

/**
 * Comprueba la sesión contra la base en cada petición, filtrando por su
 * proyecto: quitar a alguien de su lote o desactivar el proyecto corta el acceso.
 */
export async function findResidentSession(
  db: Db,
  input: { authUserId: string; projectId: string; lotId: string },
): Promise<ResidentSession | null> {
  const [row] = await db
    .select({
      residentId: residents.id,
      fullName: residents.fullName,
      projectId: projects.id,
      projectName: projects.name,
      lotId: lots.id,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
    })
    .from(residents)
    .innerJoin(
      projects,
      and(eq(projects.id, residents.projectId), eq(projects.status, "active")),
    )
    .innerJoin(
      lotResidents,
      and(
        eq(lotResidents.residentId, residents.id),
        eq(lotResidents.projectId, residents.projectId),
        eq(lotResidents.lotId, input.lotId),
      ),
    )
    .innerJoin(
      lots,
      and(eq(lots.id, lotResidents.lotId), eq(lots.projectId, lotResidents.projectId)),
    )
    .where(
      and(
        eq(residents.authUserId, input.authUserId),
        eq(residents.projectId, input.projectId),
        // Dar de baja al residente corta su sesión en la siguiente petición.
        isNull(residents.deletedAt),
      ),
    );
  if (!row) return null;

  return {
    role: "residente",
    authUserId: input.authUserId,
    residentId: row.residentId,
    userName: row.fullName.split(" ")[0] ?? row.fullName,
    projectId: row.projectId,
    projectName: row.projectName,
    lotId: row.lotId,
    lotLabel: lotLabel(row.blockNumber, row.lotNumber),
  };
}

/** Para páginas y acciones del portal: sin sesión válida, al ingreso. */
export async function requireResidentSession(): Promise<ResidentSession> {
  const session = await getResidentSession();
  if (!session) redirect(RESIDENT_LOGIN_PATH);
  return session;
}
