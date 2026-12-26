import { createHash, randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/db/client";
import { invoiceRequests, lotResidents, lots, payments, projects, residents } from "@/db/schema";
import { formatCOP } from "@/lib/money";
import type { ResidentSession } from "@/server/auth/resident-sessions";
import { safeErrorDetail } from "@/server/errors";
import { notifyPaymentApproved } from "@/server/jobs/inngest";
import { createPaymentIntent } from "@/server/payments/intents";
import { handleWompiWebhook } from "@/server/payments/webhook";

/**
 * SOLO DESARROLLO: un pago aprobado de prueba sin Wompi, por el mismo camino que
 * uno real. Crea el intento como el portal (total o abono) y lo aprueba con un
 * evento `transaction.updated` firmado aquí con un secreto de un solo uso; la
 * "consulta a Wompi" devuelve esa misma transacción. Así el pago se imputa, deja
 * su comprobante, el saldo a favor si sobra y la solicitud de factura, igual que
 * en producción. No llama a ningún servicio externo.
 */

const USAGE = `Uso (solo en desarrollo):
  pnpm dev:approve-payment --lot <id del lote>                 paga el total a pagar hoy
  pnpm dev:approve-payment --lot <id del lote> --amount 400000  abono parcial en pesos

Paga el primer residente del lote. Imprime el id del pago, para pnpm dian:send-test --payment <id>.`;

function fail(message: string): never {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { lot: { type: "string" }, amount: { type: "string" }, help: { type: "boolean" } } });
  if (values.help || !values.lot) {
    console.log(USAGE);
    process.exit(values.help ? 0 : 1);
  }
  if (process.env.NODE_ENV === "production") fail("Este script solo se ejecuta en desarrollo.");
  const lotId = z.uuid().safeParse(values.lot);
  if (!lotId.success) fail("El id del lote no es un UUID válido.");
  const amount = values.amount === undefined ? null : z.coerce.number().int().positive().safeParse(values.amount);
  if (amount && !amount.success) fail("--amount debe ser un entero de pesos mayor que cero.");

  const db = getDb();
  const [lot] = await db
    .select({
      projectId: lots.projectId,
      projectName: projects.name,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      residentId: lotResidents.residentId,
      residentName: residents.fullName,
    })
    .from(lots)
    .innerJoin(projects, eq(projects.id, lots.projectId))
    .innerJoin(lotResidents, and(eq(lotResidents.projectId, lots.projectId), eq(lotResidents.lotId, lots.id)))
    .innerJoin(residents, and(eq(residents.projectId, lots.projectId), eq(residents.id, lotResidents.residentId)))
    .where(eq(lots.id, lotId.data))
    .limit(1);
  if (!lot) fail("El lote no existe o no tiene residente.");

  const session: ResidentSession = {
    role: "residente",
    dataConsentAccepted: true,
    userName: lot.residentName,
    sessionId: crypto.randomUUID(),
    residentId: lot.residentId,
    projectId: lot.projectId,
    projectName: lot.projectName,
    lotId: lotId.data,
    lotLabel: `Manzana ${lot.blockNumber} · Lote ${lot.lotNumber}`,
  };
  const input = amount ? { mode: "partial" as const, amount: amount.data } : { mode: "total" as const };
  const intent = await createPaymentIntent(db, session, input);
  console.log(`Intento ${intent.reference}: ${formatCOP(intent.amount)} (${session.lotLabel})`);

  // Transacción y evento de Wompi simulados, firmados con un secreto que solo vive en este proceso.
  const secret = randomBytes(32).toString("hex");
  const now = new Date();
  const transaction = {
    id: `dev-${crypto.randomUUID()}`,
    reference: intent.reference,
    amountInCents: intent.amount * 100,
    status: "approved" as const,
    statusMessage: null,
    currency: "COP",
    paymentMethodType: "PSE",
    createdAt: now,
    finalizedAt: now,
  };
  const timestamp = Math.floor(now.getTime() / 1000);
  const checksum = createHash("sha256")
    .update(`${transaction.id}APPROVED${transaction.amountInCents}${timestamp}${secret}`)
    .digest("hex")
    .toUpperCase();
  const event = JSON.stringify({
    event: "transaction.updated",
    data: {
      transaction: {
        id: transaction.id,
        amount_in_cents: transaction.amountInCents,
        reference: transaction.reference,
        currency: "COP",
        payment_method_type: "PSE",
        status: "APPROVED",
      },
    },
    environment: "test",
    signature: { properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents"], checksum },
    timestamp,
    sent_at: now.toISOString(),
  });
  const status = await handleWompiWebhook(db, event, null, {
    eventsSecret: secret,
    environment: "sandbox",
    getTransaction: async (id) => (id === transaction.id ? transaction : null),
    // Con el Inngest Dev Server en marcha, la función invoice-payment factura el pago.
    onPaymentApproved: notifyPaymentApproved,
  });
  if (status !== 200) fail(`El webhook respondió ${status}.`);

  const [payment] = await db
    .select({ id: payments.id, request: invoiceRequests.status })
    .from(payments)
    .leftJoin(invoiceRequests, eq(invoiceRequests.paymentId, payments.id))
    .where(eq(payments.providerTransactionId, transaction.id));
  if (!payment) fail("El pago no quedó registrado: revisa las alertas de pagos del panel (p. ej. falta el IBC de un mes).");
  console.log(`Pago aprobado: ${payment.id}`);
  console.log(`Solicitud de factura: ${payment.request ?? "ninguna"}`);
  console.log("\nCon el Inngest Dev Server en marcha (http://localhost:8288), la función invoice-payment lo factura.");
  console.log(`Envío manual al set de pruebas de la DIAN: pnpm dian:send-test --payment ${payment.id}`);
  process.exit(0);
}

main().catch((error: unknown) => fail(error instanceof Error && !error.message.startsWith("Failed query") ? error.message : safeErrorDetail(error)));
