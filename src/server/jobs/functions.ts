import "server-only";

import { cron, type Inngest, type InngestFunction } from "inngest";

import { getDb } from "@/db/client";

import type { Db } from "../auth/types";
import { isSectionOpen } from "../sections";

import { creditNoteRequestedEvent, invoiceRequestedEvent, paymentApprovedEvent } from "./inngest";
import {
  invoicePayment,
  invoiceRequest,
  type InvoicingJobDeps,
  invoicingJobDeps,
  issueCreditNotes,
  type JobStep,
  sweepInvoices,
} from "./invoicing";
import { generateMaintenanceOrders, type MaintenanceJobDeps, sweepMaintenancePlans } from "./maintenance";

/** Facturas de un mismo proyecto que se procesan a la vez (la numeración ya se serializa en la base). */
const PROJECT_CONCURRENCY = 2;
/** Reintentos de un paso con error reintentable (red, tiempo de espera, 503), con la espera de Inngest. */
const RETRIES = 6;

type StepTools = {
  run: (id: string, fn: () => Promise<unknown>) => Promise<unknown>;
  sleep: (id: string, duration: string) => Promise<unknown>;
};

/**
 * Adapta `step` de Inngest a `JobStep`. Inngest guarda el resultado de cada paso
 * como JSON; los pasos de facturación solo devuelven ids, estados y contadores,
 * que no cambian al serializarse.
 */
function jobStep(step: StepTools): JobStep {
  return {
    run: async <T>(id: string, fn: () => Promise<T>) => (await step.run(id, fn)) as T,
    sleep: async (id, duration) => {
      await step.sleep(id, duration);
    },
  };
}

/** Las funciones de Inngest de la facturación electrónica. */
export function invoicingFunctions(client: Inngest, deps: () => InvoicingJobDeps = () => invoicingJobDeps(getDb())): InngestFunction.Any[] {
  const invoicePaymentFn = client.createFunction(
    {
      id: "invoice-payment",
      name: "Facturar un pago aprobado",
      triggers: [paymentApprovedEvent],
      concurrency: { limit: PROJECT_CONCURRENCY, key: "event.data.projectId" },
      retries: RETRIES,
    },
    async ({ event, step }) => invoicePayment(event.data, jobStep(step), deps()),
  );

  const invoiceRequestFn = client.createFunction(
    {
      id: "invoice-request",
      name: "Facturar una aplicación de saldo a favor",
      triggers: [invoiceRequestedEvent],
      concurrency: { limit: PROJECT_CONCURRENCY, key: "event.data.projectId" },
      retries: RETRIES,
    },
    async ({ event, step }) => invoiceRequest(event.data, jobStep(step), deps()),
  );

  const creditNoteFn = client.createFunction(
    {
      id: "issue-credit-note",
      name: "Emitir una nota crédito",
      triggers: [creditNoteRequestedEvent],
      concurrency: { limit: PROJECT_CONCURRENCY, key: "event.data.projectId" },
      retries: RETRIES,
    },
    async ({ event, step }) => issueCreditNotes(event.data, jobStep(step), deps()),
  );

  const sweepFn = client.createFunction(
    {
      id: "invoice-sweep",
      name: "Barrido de facturación electrónica",
      triggers: [cron("TZ=America/Bogota 0 * * * *")],
      // Un solo barrido a la vez.
      concurrency: { limit: 1 },
      retries: 2,
    },
    async ({ step }) => sweepInvoices(jobStep(step), deps()),
  );

  return [invoicePaymentFn, invoiceRequestFn, creditNoteFn, sweepFn];
}

/** Dependencias reales de la tarea de Mantenimiento: la sección se comprueba al empezar. */
export function maintenanceJobDeps(db: Db): MaintenanceJobDeps {
  return { isOpen: () => isSectionOpen("mantenimiento"), generate: (now) => generateMaintenanceOrders(db, now) };
}

/** La tarea diaria de Mantenimiento: a las 5:00 de Bogotá, un solo barrido a la vez. */
export function maintenanceFunctions(client: Inngest, deps: () => MaintenanceJobDeps = () => maintenanceJobDeps(getDb())): InngestFunction.Any[] {
  const plansFn = client.createFunction(
    {
      id: "maintenance-plans",
      name: "Órdenes de los mantenimientos preventivos",
      triggers: [cron("TZ=America/Bogota 0 5 * * *")],
      concurrency: { limit: 1 },
      retries: 2,
    },
    async ({ step }) => sweepMaintenancePlans(jobStep(step), deps()),
  );
  return [plansFn];
}
