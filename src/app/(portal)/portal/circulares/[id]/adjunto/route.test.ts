import { beforeEach, describe, expect, it, vi } from "vitest";

import { circularDraftSchema } from "@/lib/validation/circulars";
import type { ProjectSession } from "@/server/auth/staff-session";
import type { Db } from "@/server/auth/types";
import { createCircularDraft, publishCircular, setCircularPdf, withdrawCircular } from "@/server/circulars";
import { sharedTestDb } from "@/test/mariadb";
import { ADMIN, L3, NOW, P1, P2, residentSession, seedPaymentsFixture } from "@/test/payments-fixture";
import { SAMPLE_PDF } from "@/test/pdf";

import { GET } from "./route";

const mocks = vi.hoisted(() => ({ db: null as unknown, resident: vi.fn(), open: vi.fn() }));

vi.mock("@/db/client", () => ({ getDb: () => mocks.db }));
vi.mock("@/server/auth/resident-session", () => ({ getResidentSession: mocks.resident }));
vi.mock("@/server/sections", () => ({ isSectionOpen: mocks.open }));

const shared = sharedTestDb();
let db: Db;

const staff = (projectId = P1): ProjectSession => ({ authUserId: ADMIN, userName: "Ana", role: "admin", projectId, projectName: "Proyecto" });
const P2_RESIDENT = "30000000-0000-4000-8000-000000000006";
const marta = () => residentSession({ residentId: P2_RESIDENT, lotId: L3, projectId: P2, sessionId: "50000000-0000-4000-8000-000000000006" });

const download = (id: string) => GET(new Request(`http://localhost:3000/portal/circulares/${id}/adjunto`), { params: Promise.resolve({ id }) } as never);

/** Circular con PDF para `audience`; `publish`: si se publica. */
async function withPdf(over: { audience?: "project" | "blocks"; blocks?: string[] } = {}, publish = true, session = staff()) {
  const input = circularDraftSchema.parse({ title: "Aviso", body: "Texto", audience: "project", blocks: [], important: false, ...over });
  const { id } = await createCircularDraft(db, session, input, NOW);
  await setCircularPdf(db, session, id, { fileName: "aviso.pdf", pdf: SAMPLE_PDF }, NOW);
  if (publish) await publishCircular(db, session, id, NOW);
  return id;
}

beforeEach(async () => {
  vi.resetAllMocks();
  const fresh = await shared.fresh();
  db = fresh.db;
  mocks.db = db;
  mocks.open.mockReturnValue(true);
  mocks.resident.mockResolvedValue(residentSession());
  await seedPaymentsFixture(fresh.sql);
  await fresh.sql.exec(`
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values (uuid(), '${P1}', '5', '1', 100, 'middle');
    insert into residents (id, project_id, full_name, document_hash, document_last4) values ('${P2_RESIDENT}', '${P2}', 'Marta Díaz', '${"e".repeat(64)}', '3434');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P2}', '${L3}', '${P2_RESIDENT}', 'owner');
  `);
});

describe("descarga del PDF en el portal", () => {
  it("la de su proyecto o su manzana: como archivo, tipo fijo, sin caché", async () => {
    for (const id of [await withPdf(), await withPdf({ audience: "blocks", blocks: ["4"] })]) {
      const response = await download(id);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/pdf");
      expect(response.headers.get("content-disposition")).toBe(`attachment; filename="aviso.pdf"; filename*=UTF-8''aviso.pdf`);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(SAMPLE_PDF);
    }
  });

  it("borrador, retirada, otra manzana y otro proyecto: 404", async () => {
    const draftId = await withPdf({}, false);
    const withdrawn = await withPdf();
    await withdrawCircular(db, staff(), withdrawn, "Error", NOW);
    const otherBlock = await withPdf({ audience: "blocks", blocks: ["5"] });
    const otherProject = await withPdf({}, true, staff(P2));
    for (const id of [draftId, withdrawn, otherBlock, otherProject, "no-es-un-uuid"]) {
      expect((await download(id)).status, id).toBe(404);
    }
    // Marta (proyecto B) sí descarga la de su proyecto, pero no las del A.
    mocks.resident.mockResolvedValue(marta());
    expect((await download(otherProject)).status).toBe(200);
    expect((await download(await withPdf())).status).toBe(404);
  });

  it("sin sesión 401; con la sección cerrada 404 sin leer la sesión", async () => {
    const id = await withPdf();
    mocks.resident.mockResolvedValue(null);
    expect((await download(id)).status).toBe(401);
    mocks.open.mockReturnValue(false);
    mocks.resident.mockClear();
    expect((await download(id)).status).toBe(404);
    expect(mocks.resident).not.toHaveBeenCalled();
  });
});
