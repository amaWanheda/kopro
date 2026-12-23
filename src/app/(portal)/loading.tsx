import { LoadingScreen } from "@/components/feedback/loading-screen";

/**
 * Por encima del layout: cubre desde el ingreso correcto hasta que el layout
 * (sesión y menú) está listo, sin pantalla en blanco.
 */
export default function Loading() {
  return <LoadingScreen />;
}
