import "server-only";

import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDb } from "@/db/client";
import { conjuntoModules, conjuntos, residents, units, unitResidents } from "@/db/schema";
import type { Session } from "@/server/session";

import { createSupabaseServerClient } from "./supabase";

export type ResidentSession = Session & {
  role: "residente";
  authUserId: string;
  residentId: string;
  unitId: string;
  /** `Torre 4 · Apto 802` */
  unitLabel: string;
};

const claimsSchema = z.object({
  sub: z.uuid(),
  app_metadata: z.object({ kind: z.literal("resident"), unit_id: z.uuid() }),
});

export function unitLabel(tower: string | null, number: string): string {
  return tower ? `Torre ${tower} · Apto ${number}` : `Apto ${number}`;
}

/**
 * Sesión del residente. El JWT solo aporta quién es (verificado por
 * `getClaims`); el conjunto, el rol, la unidad y los módulos salen de la base
 * en cada petición, así que quitar a alguien de su unidad corta el acceso.
 */
export async function getResidentSession(): Promise<ResidentSession | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data) return null;

  const claims = claimsSchema.safeParse(data.claims);
  if (!claims.success) return null;

  const db = getDb();
  const [row] = await db
    .select({
      residentId: residents.id,
      fullName: residents.fullName,
      conjuntoId: conjuntos.id,
      conjuntoName: conjuntos.name,
      unitId: units.id,
      tower: units.tower,
      number: units.number,
    })
    .from(residents)
    .innerJoin(conjuntos, eq(conjuntos.id, residents.conjuntoId))
    .innerJoin(
      unitResidents,
      and(
        eq(unitResidents.residentId, residents.id),
        eq(unitResidents.conjuntoId, residents.conjuntoId),
        eq(unitResidents.unitId, claims.data.app_metadata.unit_id),
      ),
    )
    .innerJoin(
      units,
      and(eq(units.id, unitResidents.unitId), eq(units.conjuntoId, unitResidents.conjuntoId)),
    )
    .where(eq(residents.authUserId, claims.data.sub));
  if (!row) return null;

  const modules = await db
    .select({ module: conjuntoModules.module })
    .from(conjuntoModules)
    .where(eq(conjuntoModules.conjuntoId, row.conjuntoId));

  return {
    role: "residente",
    authUserId: claims.data.sub,
    residentId: row.residentId,
    userName: row.fullName.split(" ")[0] ?? row.fullName,
    conjuntoId: row.conjuntoId,
    conjuntoName: row.conjuntoName,
    unitId: row.unitId,
    unitLabel: unitLabel(row.tower, row.number),
    enabledModules: modules.map((m) => m.module),
  };
}

/** Para páginas y acciones del portal: sin sesión válida, al ingreso. */
export async function requireResidentSession(): Promise<ResidentSession> {
  const session = await getResidentSession();
  if (!session) redirect("/ingresar");
  return session;
}
