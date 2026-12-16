import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Kopro",
    short_name: "Kopro",
    description: "Paga la administración y consulta tus comprobantes desde el celular.",
    start_url: "/portal",
    display: "standalone",
    background_color: "#fbf9fe",
    theme_color: "#f7f4fc",
    lang: "es-CO",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
