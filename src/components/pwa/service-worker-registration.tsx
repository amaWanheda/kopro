"use client";

import { useEffect } from "react";

/**
 * Registra el service worker del portal (`public/sw.js`). Solo en producción: en desarrollo
 * interferiría con la recarga en caliente.
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {
      // Sin service worker el portal funciona igual, solo sin la página sin conexión.
    });
  }, []);
  return null;
}
