import "server-only";

import { formatCOP } from "@/lib/money";

import type { LotBalanceSnapshot } from "./lot-balance";

/** Texto del saldo con el que un lote queda disponible, o null si no tiene saldo. */
export function balanceMessage(balance: LotBalanceSnapshot): string | null {
  if (!balance.ok) {
    return "No se pudo calcular el saldo del lote porque falta un parámetro de mora. El próximo residente asignado recibirá el saldo que tenga.";
  }
  const owed = balance.capital + balance.interest;
  const debt = `una deuda de ${formatCOP(owed)} (capital ${formatCOP(balance.capital)}, mora ${formatCOP(balance.interest)})`;
  const credit = `un saldo a favor de ${formatCOP(balance.credit)}`;
  if (owed > 0 && balance.credit > 0) {
    return `El lote queda sin propietario, con ${debt} y ${credit}. El próximo residente asignado los recibirá.`;
  }
  if (owed > 0) return `El lote queda sin propietario, con ${debt}. El próximo residente asignado la recibirá.`;
  if (balance.credit > 0) return `El lote queda sin propietario, con ${credit}. El próximo residente asignado lo recibirá.`;
  return null;
}

export const UNCONFIRMED = "Revisa los avisos de este cambio y confírmalos antes de guardar.";
