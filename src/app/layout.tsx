import type { Metadata, Viewport } from "next";
import { Fraunces, Plus_Jakarta_Sans } from "next/font/google";

import "./globals.css";

/** Títulos: serif elegante. Texto: sans moderna y muy legible en móvil. */
const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  style: ["normal", "italic"],
});

const jakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "Kopro · Administración de propiedad horizontal",
    template: "%s · Kopro",
  },
  description:
    "Pagos en línea, comprobantes y comunicación con residentes para conjuntos residenciales en Colombia.",
  applicationName: "Kopro",
  appleWebApp: { capable: true, title: "Kopro", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: "#f7f4fc",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es-CO"
      className={`${fraunces.variable} ${jakarta.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
