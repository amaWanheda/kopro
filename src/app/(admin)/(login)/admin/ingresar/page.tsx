import { Suspense } from "react";
import Link from "next/link";

import { BrandLogo } from "@/components/brand/brand-logo";
import { SiteFooter } from "@/components/layout/site-footer";
import { ADMIN_FORGOT_PASSWORD_PATH, RESIDENT_LOGIN_PATH } from "@/config/auth";

import { IDLE_LOGOUT_REASON } from "@/server/auth/staff-activity";

import { StaffLoginForm } from "./login-form";

export const metadata = { title: "Ingreso de administración" };

/** Va en el grupo `(login)` para no heredar el layout protegido del panel. */
export default function StaffLoginPage({ searchParams }: PageProps<"/admin/ingresar">) {
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-10">
        <div className="mb-8 flex justify-center">
          <BrandLogo variant="full" href={RESIDENT_LOGIN_PATH} />
        </div>
        <div className="rounded-[1.75rem] border bg-card/90 p-6 shadow-xl shadow-primary/5 md:p-8">
          <h1 className="text-center text-3xl">Administración</h1>
          <p className="mt-2 text-center text-sm text-muted-foreground">
            Ingresa con tu correo y contraseña.
          </p>
          <Suspense>
            <LogoutNotice searchParams={searchParams} />
          </Suspense>
          <StaffLoginForm />
          <p className="mt-4 text-center text-sm">
            <Link href={ADMIN_FORGOT_PASSWORD_PATH} className="font-semibold text-primary hover:underline">
              ¿Olvidaste tu contraseña?
            </Link>
          </p>
        </div>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          ¿Eres residente?{" "}
          <Link href={RESIDENT_LOGIN_PATH} className="font-semibold text-primary hover:underline">
            Ir a tu portal
          </Link>
        </p>
      </main>
      <SiteFooter />
    </div>
  );
}

/** Explica por qué se volvió al ingreso. Aparte, para que el resto de la página siga estático. */
async function LogoutNotice({ searchParams }: { searchParams: PageProps<"/admin/ingresar">["searchParams"] }) {
  const { motivo } = await searchParams;
  if (motivo !== IDLE_LOGOUT_REASON) return null;
  return (
    <p role="status" className="mt-4 rounded-2xl bg-secondary/10 p-3 text-center text-sm">
      Tu sesión se cerró por inactividad. Ingresa de nuevo.
    </p>
  );
}
