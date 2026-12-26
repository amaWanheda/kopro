import Link from "next/link";

import { BrandLogo } from "@/components/brand/brand-logo";
import { SiteFooter } from "@/components/layout/site-footer";
import { RESIDENT_LOGIN_PATH } from "@/config/auth";

import { DataPolicyContent, DataPolicyDraftNotice, DataPolicyVersion } from "./data-policy-content";

export const metadata = { title: "Política de tratamiento de datos personales" };

/** Página pública y estática: sin sesión ni datos de residentes. */
export default function DataPolicyPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 md:py-10">
        <BrandLogo variant="full" className="mx-auto" />
        <article className="mt-6 rounded-[1.75rem] border bg-card p-6 shadow-xl shadow-primary/5 md:p-10">
          <h1 className="text-2xl md:text-3xl">Política de tratamiento de datos personales</h1>
          <DataPolicyDraftNotice className="mt-4" />
          <DataPolicyContent className="mt-6" />
          <DataPolicyVersion className="mt-8 border-t pt-4" />
        </article>
        <Link
          href={RESIDENT_LOGIN_PATH}
          className="mx-auto mt-5 flex min-h-11 w-fit items-center rounded-lg px-3 py-2 text-sm text-muted-foreground underline-offset-4 hover:text-primary hover:underline"
        >
          Volver al ingreso
        </Link>
      </main>
      <SiteFooter />
    </div>
  );
}
