import { Button } from "@/components/ui/button";

import { Spinner } from "./loading-screen";

/** Botón de ingreso: mientras se envía queda desactivado para evitar envíos dobles. */
export function SubmitButton({ pending }: { pending: boolean }) {
  return (
    <Button type="submit" size="lg" disabled={pending} aria-busy={pending || undefined}>
      {pending ? (
        <>
          <Spinner />
          Ingresando…
        </>
      ) : (
        "Ingresar"
      )}
    </Button>
  );
}
