import "server-only";

import type { Db } from "./auth/types";
import { BalanceUnavailableError, computeLotBalance } from "./payments/lot-fees";

/** Saldo de un lote en un día. El saldo es del lote, no del residente. */
export type LotBalanceSnapshot =
  | { ok: true; capital: number; interest: number; credit: number }
  /** Falta un parámetro de mora (IBC o tasa): no se supone ningún valor. */
  | { ok: false; reason: string };

/** Mismo cálculo que el portal y el estado de cuenta (`computeLotBalance` → `lotStatement`). */
export async function balanceSnapshot(
  db: Db,
  projectId: string,
  lotId: string,
  asOf: string,
): Promise<LotBalanceSnapshot> {
  try {
    const { capital, interest, credit } = await computeLotBalance(db, { projectId, lotId }, asOf);
    return { ok: true, capital, interest, credit };
  } catch (error) {
    if (error instanceof BalanceUnavailableError) return { ok: false, reason: error.reason };
    throw error;
  }
}
