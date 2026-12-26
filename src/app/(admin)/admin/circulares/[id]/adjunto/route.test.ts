import { beforeEach, describe, expect, it, vi } from "vitest";

import { CIRCULAR_PDF_MAX_BYTES } from "@/config/circulars";
import { circularDraftSchema } from "@/lib/validation/circulars";
import type { ProjectSession } from "@/server/auth/staff-session";
import type { Db } from "@/server/auth/types";
import { createCircularDraft, publishCircular } from "@/server/circulars";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, NOW, P1, P2, seedPaymentsFixture } from "@/test/payments-fixture";
import { SAMPLE_PDF } from "@/test/pdf";

import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  staff: vi.fn(),
  open: vi.fn(),
}));

vi.mock("@/db/client", () => ({ getDb: () => mocks.db }));
vi.mock("@/server/auth/staff-session", () => ({
  getStaffSession: mocks.staff,
  requireProjectSession: async () => {
    const session = (await mocks.staff()) as ProjectSession | null;
    if (!session) throw new Error("redirect:/ingreso");
    return session;
  },
}));
vi.mock("@/server/sections", () => ({ isSectionOpen: mocks.open }));

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

const ORIGIN = "http://localhost:3000";
const draft = () => circularDraftSchema.parse({ title: "Aviso", body: "Texto", audience: "project", blocks: [], important: false });

function upload(id: string, body: BodyInit | null, headers: Record<string, string> = {}) {
  const request = new Request(`${ORIGIN}/admin/circulares/${id}/adjunto`, {
    method: "POST",
    body,
    headers: { origin: ORIGIN, host: "localhost:3000", "sec-fetch-site": "same-origin", "x-project-id": P1, "x-file-name": encodeURIComponent("Aviso de corte.pdf"), ...headers },
    // Necesario en Node para un cuerpo en flujo.
    ...({ duplex: "half" } as object),
  });
  return POST(request, { params: Promise.resolve({ id }) } as never);
}

const download = (id: string) => GET(new Request(`${ORIGIN}/admin/circulares/${id}/adjunto`), { params: Promise.resolve({ id }) } as never);

const attachments = async () => (await sql.query<{ file_name: string; n: number }>(`select file_name, length(pdf) as n from circular_attachments`)).rows;

/** Flujo que ofrece `total` bytes en trozos de 64 KB y cuenta cuántos entregó. */
function bigStream(total: number) {
  const state = { sent: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.sent >= total) return controller.close();
      const size = Math.min(64 * 1024, total - state.sent);
      state.sent += size;
      controller.enqueue(new Uint8Array(size).fill(0x25));
    },
  });
  return { stream, state };
}

let draftId: string;

beforeEach(async () => {
  vi.resetAllMocks();
  const fresh = await shared.fresh();
  sql = fresh.sql;
  db = fresh.db;
  mocks.db = db;
  mocks.open.mockReturnValue(true);
  mocks.staff.mockResolvedValue(staff());
  await seedPaymentsFixture(sql);
  draftId = (await createCircularDraft(db, staff(), draft(), NOW)).id;
});

describe("POST (subir el PDF al borrador)", () => {
  it("guarda el PDF con el nombre limpio", async () => {
    const response = await upload(draftId, SAMPLE_PDF, { "x-file-name": encodeURIComponent("C:\\fakepath\\Aviso\u0007 de corte.pdf") });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(await attachments()).toEqual([{ file_name: "Aviso de corte.pdf", n: SAMPLE_PDF.length }]);
  });

  it("con la sección cerrada responde 404 sin leer la sesión", async () => {
    mocks.open.mockReturnValue(false);
    expect((await upload(draftId, SAMPLE_PDF)).status).toBe(404);
    expect(mocks.staff).not.toHaveBeenCalled();
    expect(await attachments()).toEqual([]);
  });

  it.each([
    ["sin Origin", { origin: "" }],
    ["desde otro origen", { origin: "https://malicioso.example" }],
    ["desde otro sitio (Sec-Fetch-Site)", { "sec-fetch-site": "cross-site" }],
  ])("%s: 403", async (_, headers) => {
    const response = await upload(draftId, SAMPLE_PDF, headers);
    expect(response.status).toBe(403);
    expect(mocks.staff).not.toHaveBeenCalled();
    expect(await attachments()).toEqual([]);
  });

  it("sin sesión 401; consejo y contador 403; sin proyecto activo 403", async () => {
    mocks.staff.mockResolvedValue(null);
    expect((await upload(draftId, SAMPLE_PDF)).status).toBe(401);
    for (const role of ["consejo", "contador"] as const) {
      mocks.staff.mockResolvedValue(staff(role));
      expect((await upload(draftId, SAMPLE_PDF)).status).toBe(403);
    }
    mocks.staff.mockResolvedValue({ ...staff(), projectId: null });
    expect((await upload(draftId, SAMPLE_PDF)).status).toBe(403);
    expect(await attachments()).toEqual([]);
  });

  it("el proyecto de la pantalla debe ser el de la sesión", async () => {
    expect((await upload(draftId, SAMPLE_PDF, { "x-project-id": P2 })).status).toBe(409);
    expect(await attachments()).toEqual([]);
  });

  it("de otro proyecto, publicada o inexistente: 404 sin leer el archivo", async () => {
    mocks.staff.mockResolvedValue(staff("admin", { projectId: P2 }));
    expect((await upload(draftId, SAMPLE_PDF, { "x-project-id": P2 })).status).toBe(404);
    mocks.staff.mockResolvedValue(staff());
    await publishCircular(db, staff(), draftId, NOW);
    const { stream, state } = bigStream(1024 * 1024);
    expect((await upload(draftId, stream)).status).toBe(404);
    expect(state.sent).toBeLessThanOrEqual(64 * 1024 * 2);
    expect((await upload("no-es-un-uuid", SAMPLE_PDF)).status).toBe(404);
    expect(await attachments()).toEqual([]);
  });

  it("un archivo que no es PDF: 415", async () => {
    const response = await upload(draftId, Buffer.from("<html><script>alert(1)</script></html>"), { "x-file-name": "falso.pdf" });
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ ok: false, error: "El archivo no es un PDF válido." });
    expect((await upload(draftId, null)).status).toBe(400);
    expect(await attachments()).toEqual([]);
  });

  it("de más de 4 MB: 413; con Content-Length que lo declara grande, sin leerlo", async () => {
    const tooBig = Buffer.concat([SAMPLE_PDF, Buffer.alloc(CIRCULAR_PDF_MAX_BYTES, 0x20)]);
    expect((await upload(draftId, tooBig)).status).toBe(413);
    const { stream, state } = bigStream(8 * 1024 * 1024);
    expect((await upload(draftId, stream, { "content-length": String(8 * 1024 * 1024) })).status).toBe(413);
    expect(state.sent).toBeLessThanOrEqual(64 * 1024 * 2);
    expect(await attachments()).toEqual([]);
  });

  it("con un Content-Length mentiroso (dice 100 bytes y manda 8 MB): corta la lectura al pasar de 4 MB", async () => {
    const { stream, state } = bigStream(8 * 1024 * 1024);
    const response = await upload(draftId, stream, { "content-length": "100" });
    expect(response.status).toBe(413);
    expect(state.sent).toBeLessThan(CIRCULAR_PDF_MAX_BYTES + 3 * 64 * 1024);
    expect(await attachments()).toEqual([]);
  });

  it("justo 4 MB pasa", async () => {
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(CIRCULAR_PDF_MAX_BYTES - 9 - 6, 0x20), Buffer.from("%%EOF\n")]);
    expect(pdf.length).toBe(CIRCULAR_PDF_MAX_BYTES);
    expect((await upload(draftId, pdf)).status).toBe(200);
    expect((await attachments())[0]?.n).toBe(CIRCULAR_PDF_MAX_BYTES);
  });
});

describe("GET (descargar en el panel)", () => {
  it("todos los roles del panel, con encabezados de descarga", async () => {
    await upload(draftId, SAMPLE_PDF);
    for (const role of ["superadmin", "admin", "consejo", "contador"] as const) {
      mocks.staff.mockResolvedValue(staff(role));
      const response = await download(draftId);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/pdf");
      expect(response.headers.get("content-disposition")).toMatch(/^attachment; /);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(SAMPLE_PDF);
    }
  });

  it("de otro proyecto o sin PDF: 404; sección cerrada: 404 sin sesión", async () => {
    await upload(draftId, SAMPLE_PDF);
    mocks.staff.mockResolvedValue(staff("admin", { projectId: P2 }));
    expect((await download(draftId)).status).toBe(404);
    mocks.staff.mockResolvedValue(staff());
    const other = await createCircularDraft(db, staff(), draft(), NOW);
    expect((await download(other.id)).status).toBe(404);
    mocks.open.mockReturnValue(false);
    mocks.staff.mockClear();
    expect((await download(draftId)).status).toBe(404);
    expect(mocks.staff).not.toHaveBeenCalled();
  });
});
