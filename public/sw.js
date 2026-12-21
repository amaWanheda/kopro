/**
 * Service worker del portal del residente.
 *
 * Solo guarda recursos estáticos (JS, CSS y fuentes con hash de /_next/static, logos e íconos)
 * y la página sin conexión. Nunca guarda páginas ni respuestas de datos: saldos, pagos y datos
 * personales siempre van a la red. /admin y /api no pasan por aquí.
 *
 * Si cambia la página sin conexión o esta lógica, sube CACHE_VERSION para que se reinstale.
 */
const CACHE_VERSION = "v1";
const CACHE_NAME = `kopro-static-${CACHE_VERSION}`;
const OFFLINE_URL = "/sin-conexion";
const MAX_ENTRIES = 200;

/** Rutas que el service worker no toca nunca, ni siquiera para mostrar la página sin conexión. */
function isExcluded(url) {
  return /^\/(?:admin|api)(?:\/|$)/.test(url.pathname);
}

/** Recursos públicos e inmutables o de marca: lo único que se guarda (además de la página sin conexión). */
function isStaticAsset(url) {
  return (
    url.origin === self.location.origin &&
    // Sin query string, salvo el id de despliegue que Vercel añade a /_next/static (?dpl=…).
    (!url.search || /^\?dpl=[\w-]+$/.test(url.search)) &&
    (url.pathname.startsWith("/_next/static/") ||
      url.pathname.startsWith("/brand/") ||
      url.pathname.startsWith("/icons/") ||
      url.pathname === "/icon.png" ||
      url.pathname === "/apple-icon.png" ||
      url.pathname === "/manifest.webmanifest")
  );
}

/** Recursos que usa la página sin conexión, sacados de su HTML. */
function assetsOf(html) {
  const urls = new Set();
  for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const url = new URL(match[1].replaceAll("&amp;", "&"), self.location.origin);
    if (isStaticAsset(url)) urls.add(url.pathname + url.search);
  }
  return [...urls];
}

async function precache() {
  const cache = await caches.open(CACHE_NAME);
  const response = await fetch(OFFLINE_URL, { cache: "reload" });
  if (!response.ok) throw new Error(`No se pudo guardar ${OFFLINE_URL}: ${response.status}`);
  const html = await response.clone().text();
  await cache.put(OFFLINE_URL, response);
  await cache.addAll(assetsOf(html));
}

async function trim(cache) {
  const keys = await cache.keys();
  const extra = keys.filter((request) => new URL(request.url).pathname !== OFFLINE_URL).slice(0, -MAX_ENTRIES);
  await Promise.all(extra.map((request) => cache.delete(request)));
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") {
    await cache.put(request, response.clone());
    await trim(cache);
  }
  return response;
}

/** Páginas: siempre de la red. Solo si no hay conexión se muestra la página sin conexión. */
async function networkOrOffline(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const offline = await caches.match(OFFLINE_URL);
    if (offline) return offline;
    throw error;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isExcluded(url)) return;

  if (request.mode === "navigate") {
    event.respondWith(networkOrOffline(request));
  } else if (isStaticAsset(url)) {
    event.respondWith(cacheFirst(request));
  }
  // Todo lo demás (datos RSC, server actions, imágenes optimizadas…) va a la red sin pasar por la caché.
});
