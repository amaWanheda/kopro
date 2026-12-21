import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PrintButton } from "@/components/payments/print-button";
import { Receipt } from "@/components/payments/receipt";
import { Button } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { requireProjectSession } from "@/server/auth/staff-session";
import { getStaffReceipt } from "@/server/payments/records";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Comprobante de pago" };

export default async function AdminReceiptPage({ params }: PageProps<"/admin/pagos/[id]/comprobante">) {
  const session = await requireProjectSession();
  const { id } = await params;
  const receipt = await getStaffReceipt(getDb(), session, id);
  if (!receipt) notFound();

  return (
    <>
      <div className="mx-auto mb-4 flex max-w-2xl flex-wrap justify-between gap-2 print:hidden">
        <Button asChild variant="outline">
          <Link href={`/admin/pagos/${id}`}>
            <ArrowLeft /> Detalle del pago
          </Link>
        </Button>
        <PrintButton />
      </div>
      <Receipt receipt={receipt} />
    </>
  );
}
