import { CheckCircle2, Clock, HelpCircle, XCircle } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getDb } from "@/db/client";
import { formatDateTimeRange } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { cn } from "@/lib/utils";
import { requireResidentSession } from "@/server/auth/resident-session";
import { type CheckoutResult, getCheckoutResult } from "@/server/payments/checkout-result";
import { getTransaction } from "@/server/payments/wompi/client";
import { getWompiEnv } from "@/server/payments/wompi/env";

// La sesión se lee en cada petición (cookies) y el estado cambia en Wompi.
export const instant = false;

export const metadata = { title: "Resultado del pago" };

const VIEWS: Record<
  CheckoutResult["kind"],
  { title: string; text: string; icon: typeof Clock; tone: string; retry: boolean }
> = {
  approved: {
    title: "Pago aprobado",
    text: "Wompi aprobó tu pago. Lo verás en Mis pagos, con su comprobante, en cuanto quede registrado.",
    icon: CheckCircle2,
    tone: "bg-mint text-mint-ink",
    retry: false,
  },
  declined: {
    title: "Pago rechazado",
    text: "Tu pago no se completó y no se hizo ningún cobro. Puedes intentarlo de nuevo.",
    icon: XCircle,
    tone: "bg-rose text-rose-ink",
    retry: true,
  },
  pending: {
    title: "Pago pendiente",
    text: "Tu banco aún está procesando el pago. Se confirmará en unos minutos y lo verás en Mis pagos.",
    icon: Clock,
    tone: "bg-butter text-butter-ink",
    retry: false,
  },
  unknown: {
    title: "No pudimos confirmar el pago",
    text: "No logramos consultar el estado de este pago ahora. Si lo completaste, se confirmará en unos minutos y lo verás en Mis pagos.",
    icon: HelpCircle,
    tone: "bg-muted text-muted-foreground",
    retry: false,
  },
};

/** Textos cuando lo que se pagaba es una reserva: el resultado habla de ella, no de las cuotas. */
const RESERVATION_TEXT: Record<Exclude<CheckoutResult["kind"], "unknown">, { title: string; text: string }> = {
  approved: {
    title: "Pago de la reserva aprobado",
    text: "Wompi aprobó tu pago. Tu reserva quedará confirmada en cuanto el pago se registre; la verás en Reservas.",
  },
  declined: {
    title: "Pago de la reserva rechazado",
    text: "Tu pago no se completó y no se hizo ningún cobro. Mientras el horario siga apartado, puedes intentarlo de nuevo desde Reservas.",
  },
  pending: {
    title: "Pago de la reserva pendiente",
    text: "Tu banco aún está procesando el pago. Si se aprueba, tu reserva quedará confirmada y la verás en Reservas.",
  },
};

/**
 * Wompi devuelve aquí al residente con `?id=<transacción>`. Solo muestra el
 * estado: no registra el pago ni cambia saldos (eso lo hace el webhook).
 */
export default async function PaymentResultPage({ searchParams }: PageProps<"/portal/pagos/resultado">) {
  const session = await requireResidentSession();

  const { id } = await searchParams;
  const result = await getCheckoutResult(getDb(), session, id, {
    getTransaction: (transactionId) => getTransaction({ config: getWompiEnv() }, transactionId),
  });
  const reservation = result.kind === "unknown" ? null : (result.reservation ?? null);
  const view = reservation && result.kind !== "unknown" ? { ...VIEWS[result.kind], ...RESERVATION_TEXT[result.kind] } : VIEWS[result.kind];
  const Icon = view.icon;
  const backHref = reservation ? "/portal/reservas" : "/portal/pagos";

  return (
    <div className="mx-auto max-w-lg">
      <PageHeader title="Resultado del pago" description={session.lotLabel} />
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
          <span className={cn("grid size-16 place-items-center rounded-3xl", view.tone)}>
            <Icon className="size-8" />
          </span>
          <h2 className="text-2xl">{view.title}</h2>
          <p className="text-muted-foreground">{view.text}</p>
          {result.kind !== "unknown" ? (
            <dl className="mt-2 grid w-full grid-cols-2 gap-2 rounded-xl bg-secondary/50 p-4 text-left text-sm">
              {reservation ? (
                <>
                  <dt className="text-muted-foreground">Reserva</dt>
                  <dd className="text-right font-semibold">{reservation.zoneName}</dd>
                  <dt className="text-muted-foreground">Horario</dt>
                  <dd className="text-right">{formatDateTimeRange(reservation.start, reservation.end)}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">Valor</dt>
              <dd className="text-right font-semibold">{formatCOP(result.amount)}</dd>
              <dt className="text-muted-foreground">Referencia</dt>
              <dd className="truncate text-right font-mono text-xs leading-5">{result.reference}</dd>
            </dl>
          ) : null}
        </CardContent>
      </Card>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        {view.retry ? (
          <Button asChild size="lg" className="sm:flex-1">
            <Link href={reservation ? "/portal/reservas" : "/portal/pagar"}>Intentar de nuevo</Link>
          </Button>
        ) : null}
        <Button asChild size="lg" variant={view.retry ? "outline" : "default"} className="sm:flex-1">
          <Link href={backHref}>{reservation ? "Ver mis reservas" : "Ver mis pagos"}</Link>
        </Button>
      </div>
    </div>
  );
}
