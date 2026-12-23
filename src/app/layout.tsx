import type { CSSProperties } from "react";
import type { Metadata, Viewport } from "next";
import { Montserrat } from "next/font/google";

import { brand } from "@/config/brand";

import "./globals.css";

const brandFont = Montserrat({
  variable: "--font-brand",
  subsets: ["latin"],
  weight: ["400", "500", "600", "800"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: `${brand.name} · ${brand.slogan}`,
    template: `%s · ${brand.name}`,
  },
  description: `${brand.slogan}: ${brand.services.join(", ")}. Consulta tu saldo, paga en línea y descarga tus comprobantes.`,
  applicationName: brand.name,
  appleWebApp: { capable: true, title: brand.name, statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: brand.colors.primary,
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Con el teclado abierto, Android encoge la ventana (dvh) y los diálogos siguen enteros a la vista.
  interactiveWidget: "resizes-content",
};

/** Conecta los colores de la marca con el tema (`globals.css`). */
const brandColors = {
  "--brand-primary": brand.colors.primary,
  "--brand-accent": brand.colors.accent,
} as CSSProperties;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es-CO" className={`${brandFont.variable} h-full antialiased`} style={brandColors}>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
