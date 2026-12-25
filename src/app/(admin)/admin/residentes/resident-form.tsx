"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";

import { FormDialog, optionsOf, SelectField, TextField } from "@/components/admin/form-dialog";
import { LotCombobox, type LotOption } from "@/components/admin/lot-combobox";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { DATA_CONSENT_CHANNEL_LABELS, DATA_CONSENT_CHANNELS } from "@/config/consent";
import { RESIDENT_RELATION_LABELS, RESIDENT_RELATIONS } from "@/config/lots";
import type { FreeLot, ResidentLot, ResidentRow } from "@/server/residents";

import { previewResidentUpdateAction, saveResidentAction } from "./actions";
import { CurrentFeeChoice, useCurrentMonthFee } from "./current-fee-choice";

/** Campos del formulario, con los lotes elegidos como `{ lotId, relation }[]`. */
export function toInput(data: FormData) {
  const relations = data.getAll("relation");
  return {
    ...Object.fromEntries(data),
    lots: data.getAll("lotId").map((lotId, i) => ({ lotId, relation: relations[i] })),
  };
}

export function ResidentForm({
  projectId,
  resident,
  freeLots,
  today,
  trigger,
}: {
  projectId: string;
  resident?: ResidentRow;
  /** Lotes sin residente del proyecto de la sesión. */
  freeLots: FreeLot[];
  today: string;
  trigger: ReactNode;
}) {
  return (
    <FormDialog
      trigger={trigger}
      title={resident ? "Editar residente" : "Crear residente"}
      action={(data, accepted) => saveResidentAction(projectId, resident?.id ?? null, toInput(data), accepted)}
      // Al editar, el servidor avisa primero qué lotes pasarán a disponible y con qué saldo.
      review={resident ? (data) => previewResidentUpdateAction(projectId, resident.id, toInput(data)) : undefined}
    >
      <PersonFields resident={resident} />
      <LotFields initial={resident?.lots ?? []} freeLots={freeLots} />
      <ConsentFields resident={resident} today={today} />
    </FormDialog>
  );
}

/** Nombre, cédula, celular y correo. Los usa también el formulario de Lotes para un residente nuevo. */
export function PersonFields({ resident }: { resident?: ResidentRow }) {
  return (
    <>
      <TextField label="Nombre completo" name="fullName" defaultValue={resident?.fullName} />
      <TextField
        label="Cédula"
        name="cedula"
        inputMode="numeric"
        placeholder={resident ? `•••• ${resident.documentLast4}` : undefined}
        hint={resident ? "Déjala en blanco para conservar la actual." : "Sin puntos. Solo quedan visibles los últimos 4 dígitos."}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Celular (opcional)"
          name="phone"
          type="tel"
          defaultValue={resident?.phone ?? undefined}
        />
        <TextField
          label="Correo (opcional)"
          name="email"
          type="email"
          defaultValue={resident?.email ?? undefined}
        />
      </div>
    </>
  );
}

/** Autorización de datos (Ley 1581). "Portal" solo lo registra el residente: se ofrece únicamente si ya es el actual. */
export function ConsentFields({ resident, today }: { resident?: ResidentRow; today: string }) {
  const channels = DATA_CONSENT_CHANNELS.filter(
    (c) => c !== "portal" || resident?.consentChannel === "portal",
  );
  return (
    <fieldset className="rounded-xl border p-4">
      <legend className="px-1 text-sm font-semibold">Autorización de datos (Ley 1581)</legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Fecha"
          name="consentDate"
          type="date"
          max={today}
          defaultValue={resident?.consentDate ?? undefined}
        />
        <SelectField
          label="Medio"
          name="consentChannel"
          placeholder="Elige"
          options={optionsOf(channels, DATA_CONSENT_CHANNEL_LABELS)}
          defaultValue={resident?.consentChannel ?? undefined}
        />
      </div>
    </fieldset>
  );
}

export function LotFields({ initial, freeLots }: { initial: ResidentLot[]; freeLots: FreeLot[] }) {
  // Al editar, sus propios lotes (ya vendidos) siguen siendo opciones válidas.
  const options: LotOption[] = [
    ...initial.map((l) => ({ id: l.lotId, blockNumber: l.blockNumber, lotNumber: l.lotNumber })),
    ...freeLots,
  ];
  const [rows, setRows] = useState<{ key: number; lotId: string | null; relation: string }[]>(() =>
    initial.length > 0
      ? initial.map((l, key) => ({ key, lotId: l.lotId, relation: l.relation }))
      : [{ key: 0, lotId: null, relation: "owner" }],
  );
  const set = (key: number, change: Partial<(typeof rows)[number]>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const free = options.length - rows.filter((r) => r.lotId !== null).length;
  // Un lote nuevo para el residente, cuando el mes en curso ya tiene cuota generada: hay que elegir.
  const currentFee = useCurrentMonthFee();
  const owned = new Set(initial.map((l) => l.lotId));
  const addsLot = rows.some((r) => r.lotId !== null && !owned.has(r.lotId));

  return (
    <fieldset className="rounded-xl border p-4">
      <legend className="px-1 text-sm font-semibold">Lotes</legend>
      <p className="mb-3 text-sm text-muted-foreground">
        Solo aparecen los lotes sin residente. Al guardar, quedan como vendidos; el lote que quites queda
        disponible.
      </p>
      {options.length === 0 ? (
        <p role="status" className="mb-3 text-sm">
          No hay lotes sin residente.{" "}
          <Link href="/admin/lotes" className="font-semibold text-primary underline-offset-4 hover:underline">
            Revisa los lotes
          </Link>
          .
        </p>
      ) : null}
      <div className="flex flex-col gap-3">
        {rows.map(({ key, lotId, relation }, i) => {
          const taken = new Set(rows.filter((r) => r.key !== key).map((r) => r.lotId));
          return (
            <div key={key} className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[1fr_10rem_auto]">
              <LotCombobox
                name="lotId"
                label={`Lote ${i + 1}`}
                options={options.filter((o) => !taken.has(o.id))}
                value={lotId}
                onChange={(id) => set(key, { lotId: id })}
              />
              <NativeSelect
                name="relation"
                aria-label={`Relación con el lote ${i + 1}`}
                className="col-start-1 sm:col-start-auto"
                value={relation}
                onChange={(e) => set(key, { relation: e.target.value })}
              >
                {RESIDENT_RELATIONS.map((r) => (
                  <option key={r} value={r}>
                    {RESIDENT_RELATION_LABELS[r]}
                  </option>
                ))}
              </NativeSelect>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Quitar lote ${i + 1}`}
                className="row-span-2 row-start-1 col-start-2 sm:row-span-1 sm:col-start-auto"
                disabled={rows.length === 1}
                onClick={() => setRows((prev) => prev.filter((r) => r.key !== key))}
              >
                <Trash2 />
              </Button>
            </div>
          );
        })}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mt-3"
        disabled={free <= 0}
        onClick={() =>
          setRows((prev) => [
            ...prev,
            { key: Math.max(...prev.map((r) => r.key)) + 1, lotId: null, relation: "owner" },
          ])
        }
      >
        <Plus /> Agregar otro lote
      </Button>
      {currentFee && addsLot ? (
        <div className="mt-4">
          <CurrentFeeChoice info={currentFee} />
        </div>
      ) : null}
    </fieldset>
  );
}
