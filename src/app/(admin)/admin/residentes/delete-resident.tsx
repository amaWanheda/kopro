"use client";

import { useState, useTransition } from "react";
import { Trash2, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { formatCOP } from "@/lib/money";
import type { DeletionLot, ResidentDeletionPreview, ResidentRow } from "@/server/residents";

import { deleteResidentAction, previewResidentDeletionAction } from "./actions";

const lotName = (l: { blockNumber: string; lotNumber: string }) => `Mz ${l.blockNumber} · Lt ${l.lotNumber}`;

/**
 * Botón de eliminar (solo ícono) con confirmación. Al abrir pide al servidor los lotes que
 * quedarán disponibles y sus saldos, calculados al día de hoy.
 */
export function DeleteResident({ projectId, resident }: { projectId: string; resident: ResidentRow }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ResidentDeletionPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const [deleting, startDeleting] = useTransition();

  function handleOpenChange(next: boolean) {
    setOpen(next);
    setError(null);
    setPreview(null);
    if (!next) return;
    startLoading(async () => {
      const result = await previewResidentDeletionAction(projectId, resident.id);
      if (result.ok) setPreview(result.data);
      else setError(result.error);
    });
  }

  function handleDelete() {
    setError(null);
    startDeleting(async () => {
      const result = await deleteResidentAction(projectId, resident.id);
      if (result.ok) setOpen(false);
      else setError(result.error);
    });
  }

  const withBalance = preview?.lots.filter(hasBalanceNotice) ?? [];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Eliminar a ${resident.fullName}`}>
          <Trash2 />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Eliminar a {resident.fullName}</DialogTitle>
        <DialogDescription>
          Deja de aparecer en el panel y ya no puede ingresar al portal. Sus pagos y su historial se
          conservan.
        </DialogDescription>

        <div className="mt-5 flex flex-col gap-4 text-sm" aria-live="polite" aria-busy={loading}>
          {loading ? <p className="text-muted-foreground">Revisando sus lotes…</p> : null}
          {preview ? (
            preview.lots.length === 0 ? (
              <p>No tiene lotes asignados.</p>
            ) : (
              <div>
                <p className="font-semibold">
                  {preview.lots.length === 1
                    ? "Este lote quedará sin residente y sin propietario:"
                    : "Estos lotes quedarán sin residente y sin propietario:"}
                </p>
                <ul className="mt-1 list-disc pl-5">
                  {preview.lots.map((l) => (
                    <li key={l.lotId}>{lotName(l)}</li>
                  ))}
                </ul>
              </div>
            )
          ) : null}

          {withBalance.length > 0 ? (
            <div role="note" className="rounded-xl bg-butter p-3 text-butter-ink">
              <p className="flex items-center gap-2 font-semibold">
                <TriangleAlert className="size-4 shrink-0" aria-hidden /> Saldos pendientes
              </p>
              <ul className="mt-1 flex flex-col gap-1">
                {withBalance.map((l) => (
                  <li key={l.lotId}>
                    <span className="font-semibold">{lotName(l)}:</span> <BalanceNotice lot={l} />
                  </li>
                ))}
              </ul>
              <p className="mt-2">El saldo sigue en el lote, no en el residente.</p>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Cancelar
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="destructive"
            disabled={!preview || loading || deleting}
            onClick={handleDelete}
          >
            {deleting ? "Eliminando…" : "Eliminar"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function hasBalanceNotice({ balance }: DeletionLot): boolean {
  return !balance.ok || balance.capital + balance.interest > 0 || balance.credit > 0;
}

function BalanceNotice({ lot: { balance } }: { lot: DeletionLot }) {
  if (!balance.ok) return <>no se pudo calcular el saldo porque falta un parámetro de mora.</>;
  const owed = balance.capital + balance.interest;
  const parts: string[] = [];
  if (owed > 0) {
    parts.push(
      `debe ${formatCOP(owed)} (capital ${formatCOP(balance.capital)}, mora ${formatCOP(balance.interest)})`,
    );
  }
  if (balance.credit > 0) parts.push(`saldo a favor de ${formatCOP(balance.credit)}`);
  return <>{parts.join("; ")}.</>;
}
