"use client";

import { createContext, use, useState, type ReactNode } from "react";

import { FormDialog, optionsOf, SelectField, TextField } from "@/components/admin/form-dialog";
import { SearchCombobox, type SearchValue } from "@/components/admin/search-combobox";
import { Button } from "@/components/ui/button";
import {
  LOT_LOCATION_LABELS,
  LOT_LOCATIONS,
  LOT_STATUS_LABELS,
  LOT_STATUSES,
  RESIDENT_RELATION_LABELS,
  RESIDENT_RELATIONS,
  type LotStatus,
} from "@/config/lots";
import { areaToInput } from "@/lib/area";
import type { LotListRow } from "@/server/lots";
import type { ResidentSearchResult } from "@/server/residents";

import { CurrentFeeChoice, useCurrentMonthFee } from "../residentes/current-fee-choice";
import { ConsentFields, PersonFields } from "../residentes/resident-form";
import { previewLotUpdateAction, saveLotAction, searchResidentsAction } from "./actions";

/** Lo que el formulario necesita para asignar el residente. Los residentes se buscan en el servidor, no se cargan todos. */
export type LotFormData = { projectId: string; today: string };

const LotFormContext = createContext<LotFormData>({ projectId: "", today: "" });

export function LotFormProvider({ value, children }: { value: LotFormData; children: ReactNode }) {
  return <LotFormContext value={value}>{children}</LotFormContext>;
}

export function LotForm({
  projectId,
  lot,
  trigger,
}: {
  projectId: string;
  lot?: LotListRow;
  trigger: ReactNode;
}) {
  return (
    <FormDialog
      trigger={trigger}
      title={lot ? "Editar lote" : "Crear lote"}
      action={(data, accepted) => saveLotAction(projectId, lot?.id ?? null, Object.fromEntries(data), accepted)}
      // Al editar, el servidor revisa primero si el cambio tiene avisos que confirmar.
      review={lot ? (data) => previewLotUpdateAction(projectId, lot.id, Object.fromEntries(data)) : undefined}
    >
      {/* Dentro del diálogo: al cerrarlo se descarta lo elegido. */}
      <LotFields lot={lot} />
    </FormDialog>
  );
}

function LotFields({ lot }: { lot?: LotListRow }) {
  const [status, setStatus] = useState<LotStatus>(lot?.status ?? "available");
  const [replacing, setReplacing] = useState(false);
  const holderId = lot?.residentId ?? null;
  // Un lote vendido siempre tiene residente: se pide si no lo tiene o si se va a cambiar.
  const asksResident = status === "sold" && (holderId === null || replacing);

  return (
    <>
      <div className="grid grid-cols-2 gap-4">
        <TextField label="Manzana" name="blockNumber" defaultValue={lot?.blockNumber} />
        <TextField label="Lote" name="lotNumber" defaultValue={lot?.lotNumber} />
      </div>
      <TextField
        label="Área en m²"
        name="areaM2"
        inputMode="decimal"
        hint="Por ejemplo 120,5. Sin puntos de miles."
        defaultValue={lot ? areaToInput(lot.areaM2) : undefined}
      />
      <div className="grid grid-cols-2 gap-4">
        <SelectField
          label="Ubicación"
          name="location"
          placeholder="Elige"
          options={optionsOf(LOT_LOCATIONS, LOT_LOCATION_LABELS)}
          defaultValue={lot?.location}
        />
        <SelectField
          label="Estado"
          name="status"
          options={optionsOf(LOT_STATUSES, LOT_STATUS_LABELS)}
          defaultValue={lot?.status ?? "available"}
          onValueChange={(value) => setStatus(LOT_STATUSES.find((s) => s === value) ?? "available")}
        />
      </div>
      {/* El residente que este formulario vio: si cambió al guardar, el servidor no lo reemplaza. */}
      {lot ? <input type="hidden" name="currentResidentId" value={holderId ?? ""} /> : null}
      {status === "sold" && holderId !== null && !replacing ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-4 text-sm">
          <p>
            <span className="text-muted-foreground">Residente del lote: </span>
            <span className="font-semibold">{lot?.residentName ?? "asignado"}</span>
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => setReplacing(true)}>
            Cambiar residente
          </Button>
        </div>
      ) : null}
      {asksResident ? (
        <LotResidentFields
          missing={lot?.status === "sold" && holderId === null}
          onKeep={replacing ? () => setReplacing(false) : undefined}
        />
      ) : null}
    </>
  );
}

const MODES = ["existing", "new"] as const;
const MODE_LABELS = { existing: "Elegir un residente existente", new: "Crear un residente nuevo" } as const;

/**
 * Sección obligatoria "Residente del lote": un residente existente del
 * proyecto o uno nuevo, con los mismos campos del formulario de Residentes.
 */
function LotResidentFields({ missing, onKeep }: { missing: boolean; onKeep?: () => void }) {
  const { projectId, today } = use(LotFormContext);
  const [mode, setMode] = useState<(typeof MODES)[number]>("existing");
  const [resident, setResident] = useState<SearchValue | null>(null);
  const currentFee = useCurrentMonthFee();

  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border p-4">
      <legend className="px-1 text-sm font-semibold">Residente del lote</legend>
      <p className="text-sm text-muted-foreground">
        {missing
          ? "Falta residente: un lote con propietario debe tener uno. Agrégalo para guardar."
          : "Un lote con propietario debe tener un residente."}
      </p>
      <div role="radiogroup" aria-label="Residente del lote" className="flex flex-col gap-2 sm:flex-row sm:gap-6">
        {MODES.map((value) => (
          <label key={value} className="flex items-center gap-2 text-sm max-lg:min-h-11">
            <input
              type="radio"
              name="residentMode"
              value={value}
              checked={mode === value}
              onChange={() => setMode(value)}
              className="accent-primary"
            />
            {MODE_LABELS[value]}
          </label>
        ))}
      </div>
      {mode === "existing" ? (
        <div className="flex flex-col gap-2">
          <span className="text-sm leading-none font-medium" aria-hidden>
            Residente
          </span>
          <SearchCombobox<ResidentSearchResult>
            name="residentId"
            label="Residente"
            placeholder="Busca por nombre o cédula"
            searchPlaceholder="Nombre o últimos 4 dígitos de la cédula"
            emptyText="No hay residentes con esa búsqueda."
            value={resident}
            onChange={setResident}
            search={(query) => searchResidentsAction(projectId, query)}
            itemId={(r) => r.id}
            itemLabel={residentLabel}
            renderItem={(r) => <ResidentResult resident={r} />}
          />
        </div>
      ) : (
        <>
          <PersonFields />
          <ConsentFields today={today} />
        </>
      )}
      <SelectField
        label="Relación con el lote"
        name="relation"
        options={optionsOf(RESIDENT_RELATIONS, RESIDENT_RELATION_LABELS)}
        defaultValue="owner"
      />
      {currentFee ? <CurrentFeeChoice info={currentFee} /> : null}
      {onKeep ? (
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={onKeep}>
          Conservar el residente actual
        </Button>
      ) : null}
    </fieldset>
  );
}

const residentLabel = (r: ResidentSearchResult) => `${r.fullName} · CC •••• ${r.documentLast4}`;

/** Nombre, últimos 4 dígitos y sus lotes: así se distinguen los homónimos. */
function ResidentResult({ resident }: { resident: ResidentSearchResult }) {
  const shown = resident.lots.slice(0, 3).join(", ");
  const rest = resident.lots.length - 3;
  return (
    <span className="flex flex-col">
      <span className="font-medium">{resident.fullName}</span>
      <span className="text-xs text-muted-foreground">
        CC •••• {resident.documentLast4} ·{" "}
        {resident.lots.length === 0 ? "Sin lotes" : `Lotes ${shown}${rest > 0 ? ` y ${rest} más` : ""}`}
      </span>
    </span>
  );
}
