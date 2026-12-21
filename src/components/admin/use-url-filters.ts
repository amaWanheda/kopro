"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

/** Filtros y página en la URL: el servidor consulta de nuevo con cada cambio. */
export function useUrlFilters() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  useEffect(() => () => clearTimeout(timer.current), []);

  /** Cambia un filtro; salvo que sea la página, vuelve a la primera. */
  function set(name: string, value: string) {
    setMany({ [name]: value });
  }

  /** Cambia varios filtros de una vez (vacío: lo quita); salvo la página, vuelve a la primera. */
  function setMany(values: Record<string, string>) {
    const next = new URLSearchParams(latest.current);
    for (const [name, value] of Object.entries(values)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    if (!("page" in values)) next.delete("page");
    const query = next.toString();
    startTransition(() => {
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    });
  }

  /** Igual, pero espera a que se termine de escribir. */
  function setLater(name: string, value: string) {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => set(name, value), 300);
  }

  return { params, pending, set, setMany, setLater };
}
