import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PrintButton } from "@/components/payments/print-button";
import { Receipt } from "@/components/payments/receipt";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { requireResidentSession } from "@/server/auth/resident-session";
import { getResidentReceipt } from "@/server/payments/records";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Comprobante de pago" };

export default async function PortalReceiptPage({ params }: PageProps<"/portal/pagos/[id]/comprobante">) {
  const session = await requireResidentSession();
  // Solo los pagos del lote de la sesión: otro lote o proyecto da 404.
  const receipt = await getResidentReceipt(getDb(), session, (await params).id);
  if (!receipt) notFound();

  return (
    <>
      <div className="mx-auto mb-4 flex max-w-2xl flex-wrap justify-between gap-2 print:hidden">
        <Button asChild variant="outline">
          <Link href="/portal/pagos">
            <ArrowLeft /> Mis pagos
          </Link>
        </Button>
        <PrintButton />
      </div>
      <Receipt receipt={receipt} />
    </>
  );
}
