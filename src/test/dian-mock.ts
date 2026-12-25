import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { inflateRawSync } from "node:zlib";

/**
 * Servidor SOAP simulado de la DIAN para las pruebas (nunca la DIAN real).
 * Respuestas con la forma del anexo 7.9-7.12 y de los XSD del WSDL oficial.
 */

export type MockOperation = "SendTestSetAsync" | "SendBillSync" | "GetStatusZip" | "GetStatus";
export type MockRequest = { operation: MockOperation; contentType: string; body: string };
/** `"hang"`: no responde nunca (para el tiempo de espera). */
export type MockReply = { status?: number; body: string } | "hang";
export type MockHandler = (request: MockRequest) => MockReply;

export type MockDian = { url: string; requests: MockRequest[]; close: () => Promise<void> };

export async function startMockDian(handler: MockHandler): Promise<MockDian> {
  const requests: MockRequest[] = [];
  const hanging: ServerResponse[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const contentType = req.headers["content-type"] ?? "";
      const operation = /action="[^"]*\/(\w+)"/.exec(contentType)?.[1] as MockOperation;
      const request = { operation, contentType, body };
      requests.push(request);
      const reply = handler(request);
      if (reply === "hang") {
        hanging.push(res);
        return;
      }
      res.writeHead(reply.status ?? 200, { "Content-Type": "application/soap+xml; charset=utf-8" });
      res.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/WcfDianCustomerServices.svc`,
    requests,
    close: async () => {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const envelope = (operation: MockOperation, body: string) =>
  `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://www.w3.org/2005/08/addressing" xmlns:u="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">` +
  `<s:Header><a:Action s:mustUnderstand="1">http://wcf.dian.colombia/IWcfDianCustomerServices/${operation}Response</a:Action></s:Header>` +
  `<s:Body>${body}</s:Body></s:Envelope>`;

export type MockDianResponse = {
  isValid: boolean;
  statusCode: string;
  description?: string;
  message?: string;
  errors?: string[];
  applicationResponse?: string;
  documentKey?: string;
};

/**
 * ApplicationResponse mínimo con lo que lee el AttachedDocument (fecha, hora y
 * código de la respuesta), con los espacios de nombres de UBL 2.1.
 */
export function testApplicationResponse(documentKey = "", issueDate = "2026-12-18", issueTime = "08:00:05-05:00"): string {
  return (
    `<?xml version="1.0" encoding="utf-8"?><ApplicationResponse xmlns="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2" ` +
    `xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">` +
    `<cbc:UBLVersionID>UBL 2.1</cbc:UBLVersionID><cbc:ID>1</cbc:ID><cbc:IssueDate>${issueDate}</cbc:IssueDate><cbc:IssueTime>${issueTime}</cbc:IssueTime>` +
    `<cac:DocumentResponse><cac:Response><cbc:ResponseCode>02</cbc:ResponseCode><cbc:Description>Documento validado por la DIAN</cbc:Description></cac:Response>` +
    `<cac:DocumentReference><cbc:ID>prueba</cbc:ID><cbc:UUID schemeName="CUFE-SHA384">${documentKey}</cbc:UUID></cac:DocumentReference></cac:DocumentResponse></ApplicationResponse>`
  );
}

function dianResponse(r: MockDianResponse): string {
  // Documento válido sin respuesta indicada: la DIAN siempre devuelve su ApplicationResponse.
  const applicationResponse =
    r.applicationResponse ?? (r.isValid && r.statusCode === "00" ? testApplicationResponse(r.documentKey ?? "") : undefined);
  const errors = (r.errors ?? []).map((e) => `<c:string>${e}</c:string>`).join("");
  return (
    `<b:ErrorMessage xmlns:c="http://schemas.microsoft.com/2003/10/Serialization/Arrays">${errors}</b:ErrorMessage>` +
    `<b:IsValid>${r.isValid}</b:IsValid><b:StatusCode>${r.statusCode}</b:StatusCode>` +
    (r.description ? `<b:StatusDescription>${r.description}</b:StatusDescription>` : `<b:StatusDescription i:nil="true"/>`) +
    (r.message ? `<b:StatusMessage>${r.message}</b:StatusMessage>` : `<b:StatusMessage i:nil="true"/>`) +
    (applicationResponse
      ? `<b:XmlBase64Bytes>${Buffer.from(applicationResponse, "utf8").toString("base64")}</b:XmlBase64Bytes>`
      : `<b:XmlBase64Bytes i:nil="true"/>`) +
    `<b:XmlBytes i:nil="true"/><b:XmlDocumentKey>${r.documentKey ?? ""}</b:XmlDocumentKey><b:XmlFileName>fv-prueba</b:XmlFileName>`
  );
}

const RESULT_NS = `xmlns:b="http://schemas.datacontract.org/2004/07/DianResponse" xmlns:i="http://www.w3.org/2001/XMLSchema-instance"`;

export const mockReplies = {
  uploaded: (zipKey: string | null, errors: string[] = []): MockReply => ({
    body: envelope(
      "SendTestSetAsync",
      `<SendTestSetAsyncResponse xmlns="http://wcf.dian.colombia"><SendTestSetAsyncResult xmlns:b="http://schemas.datacontract.org/2004/07/UploadDocumentResponse" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">` +
        (errors.length > 0
          ? `<b:ErrorMessageList xmlns:c="http://schemas.datacontract.org/2004/07/XmlParamsResponseTrackId">${errors
              .map((e) => `<c:XmlParamsResponseTrackId><c:ProcessedMessage>${e}</c:ProcessedMessage><c:Success>false</c:Success></c:XmlParamsResponseTrackId>`)
              .join("")}</b:ErrorMessageList>`
          : `<b:ErrorMessageList i:nil="true" xmlns:c="http://schemas.datacontract.org/2004/07/XmlParamsResponseTrackId"/>`) +
        (zipKey ? `<b:ZipKey>${zipKey}</b:ZipKey>` : `<b:ZipKey i:nil="true"/>`) +
        `</SendTestSetAsyncResult></SendTestSetAsyncResponse>`,
    ),
  }),
  billSync: (r: MockDianResponse): MockReply => ({
    body: envelope(
      "SendBillSync",
      `<SendBillSyncResponse xmlns="http://wcf.dian.colombia"><SendBillSyncResult ${RESULT_NS}>${dianResponse(r)}</SendBillSyncResult></SendBillSyncResponse>`,
    ),
  }),
  statusZip: (results: MockDianResponse[]): MockReply => ({
    body: envelope(
      "GetStatusZip",
      `<GetStatusZipResponse xmlns="http://wcf.dian.colombia"><GetStatusZipResult ${RESULT_NS}>${results
        .map((r) => `<b:DianResponse>${dianResponse(r)}</b:DianResponse>`)
        .join("")}</GetStatusZipResult></GetStatusZipResponse>`,
    ),
  }),
  status: (r: MockDianResponse): MockReply => ({
    body: envelope(
      "GetStatus",
      `<GetStatusResponse xmlns="http://wcf.dian.colombia"><GetStatusResult ${RESULT_NS}>${dianResponse(r)}</GetStatusResult></GetStatusResponse>`,
    ),
  }),
  fault: (reason: string, status = 500): MockReply => ({
    status,
    body:
      `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><s:Fault>` +
      `<s:Code><s:Value>s:Sender</s:Value></s:Code><s:Reason><s:Text xml:lang="es-CO">${reason}</s:Text></s:Reason>` +
      `</s:Fault></s:Body></s:Envelope>`,
  }),
};

/** Lee el único archivo de un ZIP (cabecera local + deflate), como lo haría la DIAN. */
export function readSingleFileZip(zip: Buffer): { name: string; content: string } {
  if (zip.readUInt32LE(0) !== 0x04034b50) throw new Error("No es un ZIP.");
  const size = zip.readUInt32LE(18);
  const nameLength = zip.readUInt16LE(26);
  const extraLength = zip.readUInt16LE(28);
  const start = 30 + nameLength + extraLength;
  return {
    name: zip.subarray(30, 30 + nameLength).toString("ascii"),
    content: inflateRawSync(zip.subarray(start, start + size)).toString("utf8"),
  };
}
