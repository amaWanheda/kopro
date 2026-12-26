import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * `public/sw.js` en un entorno simulado: caché en memoria y una red que responde
 * lo que se le pida (o falla, si se simula sin conexión).
 */
const SOURCE = readFileSync(fileURLToPath(new URL("../../../public/sw.js", import.meta.url)), "utf8");
const ORIGIN = "https://portal.test";

const OFFLINE_HTML = `<!DOCTYPE html><html><head>
<link rel="stylesheet" href="/_next/static/css/app.css?dpl=dpl_123"/>
<link rel="preload" href="/_next/static/media/montserrat.woff2" as="font"/>
<script src="/_next/static/chunks/main.js"></script>
</head><body><img src="/brand/logo-full.png"/><a href="/portal">Intentar de nuevo</a></body></html>`;

type Listener = (event: FakeEvent) => void;
type FakeEvent = {
  request: Request;
  respondWith: (response: Promise<Response>) => void;
  waitUntil: (promise: Promise<unknown>) => void;
};

function setup() {
  const store = new Map<string, Map<string, Response>>();
  const listeners = new Map<string, Listener>();
  const network: string[] = [];
  const state = { online: true };

  const keyOf = (input: Request | string) => new URL(typeof input === "string" ? input : input.url, ORIGIN).href;
  const openCache = (name: string) => {
    const entries = store.get(name) ?? new Map<string, Response>();
    store.set(name, entries);
    return {
      match: async (input: Request | string) => entries.get(keyOf(input))?.clone(),
      put: async (input: Request | string, response: Response) => void entries.set(keyOf(input), response),
      addAll: async (urls: string[]) => {
        for (const url of urls) entries.set(keyOf(url), await fakeFetch(url));
      },
      keys: async () => [...entries.keys()].map((url) => new Request(url)),
      delete: async (input: Request | string) => entries.delete(keyOf(input)),
    };
  };

  async function fakeFetch(input: Request | string): Promise<Response> {
    const url = keyOf(input);
    network.push(new URL(url).pathname + new URL(url).search);
    if (!state.online) throw new TypeError("Failed to fetch");
    const body = new URL(url).pathname === "/sin-conexion" ? OFFLINE_HTML : `contenido de ${url}`;
    const response = new Response(body, { status: 200 });
    // Las respuestas del mismo origen son de tipo "basic".
    Object.defineProperty(response, "type", { value: "basic" });
    return response;
  }

  const self = {
    location: new URL(ORIGIN),
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const caches = {
    open: async (name: string) => openCache(name),
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
    match: async (input: Request | string) => {
      for (const name of store.keys()) {
        const hit = await openCache(name).match(input);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  runInNewContext(SOURCE, { self, caches, fetch: fakeFetch, URL, Request, Response, Promise, Set, Error });

  async function dispatch(type: string, request = new Request(ORIGIN)) {
    let waited: Promise<unknown> | undefined;
    let responded: Promise<Response> | undefined;
    listeners.get(type)?.({
      request,
      respondWith: (r) => void (responded = r),
      waitUntil: (p) => void (waited = p),
    });
    await waited;
    return responded;
  }

  const cachedPaths = () =>
    [...store.values()].flatMap((entries) => [...entries.keys()].map((url) => new URL(url).pathname));

  return { dispatch, cachedPaths, network, state, store };
}

/** Navegación (`mode: "navigate"` no se puede fijar en un Request de Node). */
function navigation(path: string): Request {
  const request = new Request(ORIGIN + path);
  Object.defineProperty(request, "mode", { value: "navigate" });
  return request;
}

let sw: ReturnType<typeof setup>;

beforeEach(async () => {
  sw = setup();
  await sw.dispatch("install");
});

describe("service worker del portal", () => {
  it("al instalarse guarda solo la página sin conexión y sus recursos estáticos", () => {
    expect(sw.cachedPaths().sort()).toEqual(
      [
        "/sin-conexion",
        "/_next/static/css/app.css",
        "/_next/static/media/montserrat.woff2",
        "/_next/static/chunks/main.js",
        "/brand/logo-full.png",
      ].sort(),
    );
  });

  it("las páginas van siempre a la red y no se guardan", async () => {
    for (const path of ["/portal", "/portal/pagar", "/portal/pagos/abc/comprobante", "/"]) {
      const response = await sw.dispatch("fetch", navigation(path));
      expect(await response?.text()).toBe(`contenido de ${ORIGIN}${path}`);
    }
    expect(sw.cachedPaths()).not.toEqual(expect.arrayContaining(["/portal"]));
    expect(sw.cachedPaths().filter((p) => p.startsWith("/portal"))).toEqual([]);
  });

  it("sin conexión muestra la página sin conexión, nunca un saldo guardado", async () => {
    await sw.dispatch("fetch", navigation("/portal"));
    sw.state.online = false;
    const response = await sw.dispatch("fetch", navigation("/portal"));
    expect(await response?.text()).toBe(OFFLINE_HTML);
  });

  it("no toca /admin ni /api, ni con conexión ni sin ella", async () => {
    sw.state.online = false;
    for (const path of ["/admin", "/admin/pagos", "/api/webhooks/wompi"]) {
      expect(await sw.dispatch("fetch", navigation(path))).toBeUndefined();
      expect(await sw.dispatch("fetch", new Request(ORIGIN + path))).toBeUndefined();
    }
  });

  it("los datos (RSC, server actions, imágenes optimizadas) no pasan por la caché", async () => {
    const requests = [
      new Request(`${ORIGIN}/portal?_rsc=abc`, { headers: { rsc: "1" } }),
      new Request(`${ORIGIN}/portal/pagar`, { method: "POST", body: "x" }),
      new Request(`${ORIGIN}/_next/image?url=%2Fbrand%2Flogo.png&w=640&q=75`),
      new Request(`${ORIGIN}/_next/static/chunks/x.js?token=abc`),
      new Request("https://checkout.wompi.co/p/"),
    ];
    for (const request of requests) expect(await sw.dispatch("fetch", request)).toBeUndefined();
  });

  it("los recursos estáticos se sirven de la caché y se guardan la primera vez", async () => {
    const path = "/_next/static/chunks/nuevo.js";
    await sw.dispatch("fetch", new Request(ORIGIN + path));
    expect(sw.cachedPaths()).toContain(path);
    sw.state.online = false;
    const response = await sw.dispatch("fetch", new Request(ORIGIN + path));
    expect(await response?.text()).toBe(`contenido de ${ORIGIN}${path}`);
  });

  it("al activarse borra las cachés de versiones anteriores", async () => {
    sw.store.set("kopro-static-v0", new Map([[`${ORIGIN}/portal`, new Response("saldo viejo")]]));
    await sw.dispatch("activate");
    expect([...sw.store.keys()]).toEqual(["kopro-static-v2"]);
  });
});
