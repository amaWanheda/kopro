import { Download } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { PaymentsTable } from "@/components/payments/payments-table";
import { Button } from "@/components/ui/button";
import { demoPayments } from "@/server/demo-data";
import { assertModuleEnabled } from "@/server/modules";
import { getSession } from "@/server/session";

export const metadata = { title: "Pagos" };

export default async function AdminPaymentsPage() {
  const session = await getSession("admin");
  assertModuleEnabled(session, "payments");

  return (
    <>
      <PageHeader
        title="Pagos"
        description="Pagos recibidos por PSE. Busca, filtra y exporta para contabilidad."
        actions={
          <Button variant="outline" disabled title="Próximamente">
            <Download /> Exportar a Excel
          </Button>
        }
      />
      <PaymentsTable data={[...demoPayments]} />
    </>
  );
}
