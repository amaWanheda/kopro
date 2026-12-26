import Link from "next/link";
import { History, Phone, Search } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GATE_AUTHORIZER_LABELS, GATE_VISIT_KIND_LABELS } from "@/config/gate";
import { hasRole, PORTERIA_READ_ROLES, PORTERIA_WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDate, formatDay, formatTime } from "@/lib/dates";
import { lotLabel } from "@/server/auth/resident-session";
import { requireProjectSession } from "@/server/auth/staff-session";
import { type GateContact, type GateLot, getGateBoard, listGateLots } from "@/server/gate";
import { requireSection } from "@/server/sections";

import {
  DeliverPackageForm,
  DenyAnnouncementForm,
  DenyWalkInForm,
  EntryButton,
  ExitButton,
  type LotOption,
  ReceivePackageForm,
  ReturnPackageForm,
  VoidVisitForm,
  WalkInForm,
} from "./gate-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Portería" };

const labelOf = (lot: GateLot) => lotLabel(lot.blockNumber, lot.lotNumber);

/** Residente del lote: nombre y, para quien registra, botón para llamarlo. Nunca su correo, cédula ni saldo. */
function Contact({ contact }: { contact: GateContact | null }) {
  if (!contact) return <p className="text-sm text-muted-foreground">Lote sin residente.</p>;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm">
        Residente: <span className="font-medium">{contact.name}</span>
      </p>
      {contact.phone ? (
        <Button asChild size="lg" variant="outline">
          <a href={`tel:${contact.phone}`} aria-label={`Llamar a ${contact.name}`}>
            <Phone /> Llamar
          </a>
        </Button>
      ) : null}
    </div>
  );
}

function Item({ children, testId }: { children: React.ReactNode; testId: string }) {
  return (
    <li className="flex flex-col gap-3 rounded-2xl border bg-card p-4" data-testid={testId}>
      {children}
    </li>
  );
}

function Section({ title, count, empty, children }: { title: string; count: number; empty: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-xl font-semibold">
        {title} <Badge variant="outline">{count.toLocaleString("es-CO")}</Badge>
      </h2>
      {count === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : <ul className="grid gap-3 md:grid-cols-2">{children}</ul>}
    </section>
  );
}

/**
 * Portería: pensada primero para el celular. Arriba, la búsqueda por manzana y
 * lote o por nombre; debajo, «Hoy» (anuncios vigentes), «Adentro» (sin salida) y
 * «Paquetes por entregar». Consejo solo lee y sin el teléfono del residente.
 */
export default async function GatePage({ searchParams }: PageProps<"/admin/porteria">) {
  requireSection("admin", "porteria");
  const session = await requireProjectSession(PORTERIA_READ_ROLES);
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.slice(0, 40) : undefined;
  const db = getDb();
  const canWrite = hasRole(session.role, PORTERIA_WRITE_ROLES);
  const [board, lots] = await Promise.all([getGateBoard(db, session, q), canWrite ? listGateLots(db, session) : Promise.resolve([])]);
  const lotOptions: LotOption[] = lots.map((l) => ({ id: l.id, label: labelOf(l) }));
  const searchedLotId = board.lot?.lot.id;

  return (
    <>
      <PageHeader
        title="Portería"
        description={`Visitas y paquetes · ${session.projectName}`}
        actions={
          <Button asChild variant="outline" size="lg">
            <Link href="/admin/porteria/historial">
              <History /> Historial
            </Link>
          </Button>
        }
      />

      <form method="get" role="search" className="mb-4 flex gap-2">
        <Input
          name="q"
          defaultValue={q}
          placeholder="Manzana y lote (4-12) o nombre"
          aria-label="Buscar por manzana y lote o por nombre"
          className="h-12 text-base"
          maxLength={40}
        />
        <Button type="submit" size="lg" aria-label="Buscar">
          <Search />
        </Button>
      </form>
      {q ? (
        <p className="mb-4 text-sm">
          <Link href="/admin/porteria" className="text-primary underline-offset-4 hover:underline">
            Ver todo lo de hoy
          </Link>
        </p>
      ) : null}
      {board.lotNotFound ? (
        <p role="status" className="mb-4 text-sm text-muted-foreground">
          No hay un lote así en el proyecto. Escribe la manzana y el lote, por ejemplo 4-12.
        </p>
      ) : null}
      {board.lot ? (
        <div className="mb-6 flex flex-col gap-3 rounded-2xl border-2 border-primary/30 bg-card p-4" data-testid="gate-lot">
          <p className="text-lg font-semibold">{labelOf(board.lot.lot)}</p>
          <Contact contact={board.lot.contact} />
        </div>
      ) : null}

      {canWrite ? (
        <div className="mb-8 grid gap-2 sm:flex sm:flex-wrap">
          <WalkInForm projectId={session.projectId} lots={lotOptions} defaultLotId={searchedLotId} />
          <ReceivePackageForm projectId={session.projectId} lots={lotOptions} defaultLotId={searchedLotId} />
          <DenyWalkInForm projectId={session.projectId} lots={lotOptions} defaultLotId={searchedLotId} />
        </div>
      ) : null}

      <div className="flex flex-col gap-8">
        <Section title="Hoy" count={board.today.length} empty="No hay visitas anunciadas para hoy.">
          {board.today.map((a) => (
            <Item key={a.id} testId="gate-today">
              <div>
                <p className="font-semibold">
                  {labelOf(a.lot)} · {GATE_VISIT_KIND_LABELS[a.kind]}
                </p>
                <p className="text-lg">{a.visitorName}</p>
                <p className="text-sm text-muted-foreground">
                  {a.plate ? `Placa ${a.plate} · ` : ""}
                  {a.startsOn === a.endsOn ? formatDay(a.startsOn) : `${formatDay(a.startsOn)} a ${formatDay(a.endsOn)}`}
                </p>
              </div>
              <Contact contact={a.contact} />
              {a.inside ? (
                <Badge variant="secondary">Adentro</Badge>
              ) : canWrite ? (
                <div className="grid grid-cols-2 gap-2">
                  <EntryButton projectId={session.projectId} announcementId={a.id} />
                  <DenyAnnouncementForm projectId={session.projectId} announcementId={a.id} />
                </div>
              ) : null}
            </Item>
          ))}
        </Section>

        <Section title="Adentro" count={board.inside.length} empty="No hay nadie adentro.">
          {board.inside.map((v) => (
            <Item key={v.id} testId="gate-inside">
              <div>
                <p className="font-semibold">
                  {labelOf(v.lot)} · {GATE_VISIT_KIND_LABELS[v.kind]}
                </p>
                <p className="text-lg">{v.visitorName}</p>
                <p className="text-sm text-muted-foreground">
                  {v.plate ? `Placa ${v.plate} · ` : ""}Entró a las {formatTime(v.recordedAt)} ·{" "}
                  {v.announced ? "Anunciada" : `Autorizó: ${v.authorizedBy ? GATE_AUTHORIZER_LABELS[v.authorizedBy].toLowerCase() : "—"}`}
                </p>
              </div>
              <Contact contact={v.contact} />
              {canWrite ? (
                <div className="flex flex-col gap-2">
                  <ExitButton projectId={session.projectId} visitId={v.id} />
                  <VoidVisitForm projectId={session.projectId} visitId={v.id} />
                </div>
              ) : null}
            </Item>
          ))}
        </Section>

        <Section title="Paquetes por entregar" count={board.packages.length} empty="No hay paquetes por entregar.">
          {board.packages.map((p) => (
            <Item key={p.id} testId="gate-package">
              <div>
                <p className="font-semibold">{labelOf(p.lot)}</p>
                <p className="text-lg">{p.description}</p>
                <p className="text-sm text-muted-foreground">
                  {p.carrier ? `${p.carrier} · ` : ""}Recibido el {formatDate(p.receivedAt)} a las {formatTime(p.receivedAt)}
                </p>
              </div>
              <Contact contact={p.contact} />
              {canWrite ? (
                <div className="grid grid-cols-2 gap-2">
                  <DeliverPackageForm projectId={session.projectId} packageId={p.id} />
                  <ReturnPackageForm projectId={session.projectId} packageId={p.id} />
                </div>
              ) : null}
            </Item>
          ))}
        </Section>
      </div>
    </>
  );
}
