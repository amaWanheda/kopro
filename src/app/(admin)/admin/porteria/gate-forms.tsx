"use client";

import { useState, useTransition } from "react";
import { Ban, DoorOpen, LogIn, LogOut, PackageCheck, PackagePlus, Undo2, UserPlus, XCircle } from "lucide-react";

import { FormDialog, optionsOf, SelectField, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import {
  GATE_AUTHORIZER_LABELS,
  GATE_AUTHORIZERS,
  GATE_CARRIER_MAX,
  GATE_NAME_MAX,
  GATE_PACKAGE_DESCRIPTION_MAX,
  GATE_PRIVACY_HINT,
  GATE_REASON_MAX,
  GATE_VISIT_KIND_LABELS,
  GATE_VISIT_KINDS,
} from "@/config/gate";
import type { ActionResult } from "@/lib/action-result";

import {
  deliverPackageAction,
  receivePackageAction,
  recordDenialAction,
  recordEntryAction,
  recordExitAction,
  recordWalkInAction,
  returnPackageAction,
  voidVisitAction,
} from "./actions";

/*
 * Formularios de Portería, pensados primero para el celular: botones grandes y
 * acciones a un toque; solo lo que no se deshace (la salida) pide confirmación.
 * Entregar, devolver, anular y rechazar abren un diálogo que pide el dato que
 * falta. Ningún campo pide cédula, teléfono ni foto del visitante.
 */

export type LotOption = { id: string; label: string };

const kinds = optionsOf(GATE_VISIT_KINDS, GATE_VISIT_KIND_LABELS);
const authorizers = optionsOf(GATE_AUTHORIZERS, GATE_AUTHORIZER_LABELS);

const NAME_HINT = `Persona o empresa, máximo ${GATE_NAME_MAX} caracteres. ${GATE_PRIVACY_HINT}`;
const PLATE_HINT = "Opcional. Solo letras y números.";
const REASON_HINT = `Máximo ${GATE_REASON_MAX} caracteres. ${GATE_PRIVACY_HINT}`;

function LotField({ lots, defaultLotId }: { lots: readonly LotOption[]; defaultLotId?: string }) {
  return (
    <SelectField
      label="Lote"
      name="lotId"
      placeholder={defaultLotId ? undefined : "Elige el lote"}
      options={lots.map((l) => ({ value: l.id, label: l.label }))}
      defaultValue={defaultLotId}
    />
  );
}

function VisitorFields() {
  return (
    <>
      <SelectField label="Tipo" name="kind" placeholder="Elige" options={kinds} />
      <TextField label="Nombre" name="visitorName" maxLength={GATE_NAME_MAX} hint={NAME_HINT} />
      <TextField label="Placa" name="plate" maxLength={12} hint={PLATE_HINT} autoCapitalize="characters" />
    </>
  );
}

/** Visita no anunciada: sin quién la autorizó no se guarda. */
export function WalkInForm({ projectId, lots, defaultLotId }: { projectId: string; lots: readonly LotOption[]; defaultLotId?: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="lg" className="w-full sm:w-auto">
          <UserPlus /> Visita no anunciada
        </Button>
      }
      title="Visita no anunciada"
      description="La hora la pone el sistema."
      submitLabel="Registrar entrada"
      action={(data) => recordWalkInAction(projectId, data)}
    >
      <LotField lots={lots} defaultLotId={defaultLotId} />
      <VisitorFields />
      <SelectField label="¿Quién autorizó la entrada?" name="authorizedBy" placeholder="Elige" options={authorizers} />
    </FormDialog>
  );
}

/** No se permitió el ingreso a alguien que no estaba anunciado. */
export function DenyWalkInForm({ projectId, lots, defaultLotId }: { projectId: string; lots: readonly LotOption[]; defaultLotId?: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="lg" variant="outline" className="w-full sm:w-auto">
          <Ban /> No se permitió el ingreso
        </Button>
      }
      title="No se permitió el ingreso"
      submitLabel="Registrar"
      action={(data) => recordDenialAction(projectId, data)}
    >
      <LotField lots={lots} defaultLotId={defaultLotId} />
      <VisitorFields />
      <TextField label="Motivo" name="reason" maxLength={GATE_REASON_MAX} hint={REASON_HINT} />
    </FormDialog>
  );
}

/** Paquete para un lote con residente: queda «Por entregar». */
export function ReceivePackageForm({ projectId, lots, defaultLotId }: { projectId: string; lots: readonly LotOption[]; defaultLotId?: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="lg" variant="outline" className="w-full sm:w-auto">
          <PackagePlus /> Recibir paquete
        </Button>
      }
      title="Recibir paquete"
      submitLabel="Registrar paquete"
      action={(data) => receivePackageAction(projectId, data)}
    >
      <LotField lots={lots} defaultLotId={defaultLotId} />
      <TextField
        label="Descripción"
        name="description"
        maxLength={GATE_PACKAGE_DESCRIPTION_MAX}
        hint={`Por ejemplo: caja mediana. Máximo ${GATE_PACKAGE_DESCRIPTION_MAX} caracteres. ${GATE_PRIVACY_HINT}`}
      />
      <TextField label="Empresa" name="carrier" maxLength={GATE_CARRIER_MAX} hint="Opcional. La transportadora o la tienda." />
    </FormDialog>
  );
}

function ErrorText({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

/** Botón de un toque: ejecuta la acción y muestra el error, si lo hay. */
function OneTapButton({
  label,
  pendingLabel,
  icon,
  run,
  variant = "default",
}: {
  label: string;
  pendingLabel: string;
  icon: React.ReactNode;
  run: () => Promise<ActionResult>;
  variant?: "default" | "outline";
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <Button
        size="lg"
        variant={variant}
        className="w-full"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await run();
            setError(result.ok ? null : result.error);
          })
        }
      >
        {icon} {pending ? pendingLabel : label}
      </Button>
      <ErrorText error={error} />
    </div>
  );
}

/** Entrada de un anuncio vigente: un toque (si fue un error, se anula). */
export function EntryButton({ projectId, announcementId }: { projectId: string; announcementId: string }) {
  return <OneTapButton label="Registrar entrada" pendingLabel="Registrando…" icon={<LogIn />} run={() => recordEntryAction(projectId, announcementId)} />;
}

/** El anunciado no pudo entrar: pide el motivo. */
export function DenyAnnouncementForm({ projectId, announcementId }: { projectId: string; announcementId: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="lg" variant="outline" className="w-full">
          <Ban /> No permitir
        </Button>
      }
      title="No se permitió el ingreso"
      submitLabel="Registrar"
      action={(data) => {
        data.set("announcementId", announcementId);
        return recordDenialAction(projectId, data);
      }}
    >
      <TextField label="Motivo" name="reason" maxLength={GATE_REASON_MAX} hint={REASON_HINT} />
    </FormDialog>
  );
}

/** Salida: no se deshace, así que pide confirmación. */
export function ExitButton({ projectId, visitId }: { projectId: string; visitId: string }) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  if (!confirming) {
    return (
      <Button size="lg" className="w-full" onClick={() => setConfirming(true)}>
        <LogOut /> Registrar salida
      </Button>
    );
  }
  return (
    <div role="group" aria-label="Confirmar salida" className="flex flex-col gap-2 rounded-xl border p-3 text-sm">
      <p>La salida se registra una sola vez y no se deshace.</p>
      <div className="grid grid-cols-2 gap-2">
        <Button size="lg" variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
          Volver
        </Button>
        <Button
          size="lg"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await recordExitAction(projectId, visitId);
              if (result.ok) setConfirming(false);
              setError(result.ok ? null : result.error);
            })
          }
        >
          <DoorOpen /> {pending ? "Registrando…" : "Sí, salió"}
        </Button>
      </div>
      <ErrorText error={error} />
    </div>
  );
}

/** Anula un registro equivocado, con un motivo. */
export function VoidVisitForm({ projectId, visitId }: { projectId: string; visitId: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="lg" variant="ghost" className="w-full">
          <XCircle /> Anular registro
        </Button>
      }
      title="Anular registro"
      description="Úsalo solo si el registro fue un error. No se deshace: si hace falta, registra otro."
      submitLabel="Anular"
      action={(data) => voidVisitAction(projectId, visitId, data)}
    >
      <TextField label="Motivo" name="reason" maxLength={GATE_REASON_MAX} hint={REASON_HINT} />
    </FormDialog>
  );
}

/** Entrega del paquete: pide el nombre de quien lo recibe (no se deshace). */
export function DeliverPackageForm({ projectId, packageId }: { projectId: string; packageId: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="lg" className="w-full">
          <PackageCheck /> Entregar
        </Button>
      }
      title="Entregar paquete"
      description="La entrega no se deshace."
      submitLabel="Confirmar entrega"
      action={(data) => deliverPackageAction(projectId, packageId, data)}
    >
      <TextField label="¿Quién lo recibe?" name="recipientName" maxLength={GATE_NAME_MAX} hint={`Nombre. ${GATE_PRIVACY_HINT}`} />
    </FormDialog>
  );
}

/** Devolución del paquete, con un motivo (no se deshace). */
export function ReturnPackageForm({ projectId, packageId }: { projectId: string; packageId: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="lg" variant="outline" className="w-full">
          <Undo2 /> Devolver
        </Button>
      }
      title="Devolver paquete"
      description="La devolución no se deshace."
      submitLabel="Confirmar devolución"
      action={(data) => returnPackageAction(projectId, packageId, data)}
    >
      <TextField label="Motivo" name="reason" maxLength={GATE_REASON_MAX} hint={REASON_HINT} />
    </FormDialog>
  );
}
