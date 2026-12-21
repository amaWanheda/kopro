"use client";

import type { ReactNode } from "react";

import { FormDialog, optionsOf, SelectField, TextField } from "@/components/admin/form-dialog";
import {
  LOT_LOCATION_LABELS,
  LOT_LOCATIONS,
  LOT_STATUS_LABELS,
  LOT_STATUSES,
} from "@/config/lots";
import { areaToInput } from "@/lib/area";
import type { LotRow } from "@/server/lots";

import { saveLotAction } from "./actions";

export function LotForm({
  projectId,
  lot,
  trigger,
}: {
  projectId: string;
  lot?: LotRow;
  trigger: ReactNode;
}) {
  return (
    <FormDialog
      trigger={trigger}
      title={lot ? "Editar lote" : "Crear lote"}
      action={(data) => saveLotAction(projectId, lot?.id ?? null, Object.fromEntries(data))}
    >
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
        />
      </div>
    </FormDialog>
  );
}
