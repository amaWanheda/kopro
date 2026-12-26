import { redirect } from "next/navigation";

import { signOutAction } from "@/app/(auth)/actions";
import { DataPolicyContent, DataPolicyDraftNotice, DataPolicyVersion } from "@/app/tratamiento-de-datos/data-policy-content";
import { BrandLogo } from "@/components/brand/brand-logo";
import { SiteFooter } from "@/components/layout/site-footer";
import { Button } from "@/components/ui/button";
import { DATA_CONSENT_VERSION, RESIDENT_LOGIN_PATH } from "@/config/auth";
import { getResidentSessionPendingConsent } from "@/server/auth/resident-session";

import { ConsentForm } from "./consent-form";

export const metadata = { title: "Autorización de datos personales" };

// La sesión se lee en cada petición (cookies).
export const instant = false;

/**
 * Autorización de la política de datos, la primera vez que ingresa (o cuando
 * cambia la versión). Está fuera de `/portal`, cuyo layout ya exige la autorización.
 */
export default async function DataConsentPage() {
  const session = await getResidentSessionPendingConsent();
  if (!session) redirect(RESIDENT_LOGIN_PATH);
  if (session.dataConsentAccepted) redirect("/portal");

  return (
    <div className="flex min-h-dvh flex-col">
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8 md:py-10">
        <BrandLogo variant="full" className="mx-auto" />
        <div className="mt-6 rounded-[1.75rem] border bg-card p-6 shadow-xl shadow-primary/5 md:p-8">
          <h1 className="text-2xl md:text-3xl">Antes de continuar</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Lee la política de tratamiento de datos personales y autoriza su uso para entrar a tu portal.
          </p>
          <DataPolicyDraftNotice className="mt-4" />
          <section
            aria-label="Política de tratamiento de datos personales"
            tabIndex={0}
            className="mt-4 max-h-[50dvh] overflow-y-auto rounded-xl border bg-background p-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:p-6"
          >
            <DataPolicyContent />
            <DataPolicyVersion className="mt-6 border-t pt-4" />
          </section>
          <ConsentForm version={DATA_CONSENT_VERSION} />
          <form action={signOutAction} className="mt-3">
            <Button type="submit" variant="outline" size="lg" className="w-full">
              Salir
            </Button>
          </form>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
