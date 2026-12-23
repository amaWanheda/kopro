import { Suspense } from "react";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { BrandLogo } from "@/components/brand/brand-logo";
import { SiteFooter } from "@/components/layout/site-footer";
import { ServiceWorkerRegistration } from "@/components/pwa/service-worker-registration";
import { ADMIN_LOGIN_PATH, LAST_PROJECT_COOKIE } from "@/config/auth";
import { getDb } from "@/db/client";
import { logLoginFailure } from "@/server/auth/login-service";
import { findSessionHome } from "@/server/auth/session-home";
import { listActiveProjects, type ProjectOption } from "@/server/projects";

import { LoginForm } from "./login-form";

// Se mira la sesión antes de mostrar nada: quien ya ingresó no alcanza a ver el formulario.
export const instant = false;

/** Los proyectos se leen en cada visita: uno recién creado aparece de inmediato. */
async function LoginFormLoader() {
  const last = (await cookies()).get(LAST_PROJECT_COOKIE)?.value;

  let projects: ProjectOption[] = [];
  let loadError: string | null = null;
  try {
    projects = await listActiveProjects(getDb());
  } catch (error) {
    logLoginFailure("listActiveProjects", error);
    loadError = "No pudimos cargar los proyectos. Intenta de nuevo en unos minutos.";
  }

  return (
    <LoginForm
      projects={projects}
      // Solo se preselecciona si sigue activo.
      initialProjectId={projects.find((c) => c.id === last)?.id ?? null}
      loadError={loadError}
    />
  );
}

/** Única entrada: el ingreso del residente. */
export default async function HomePage() {
  const home = await findSessionHome();
  if (home) redirect(home);

  return (
    <div className="flex min-h-dvh flex-col">
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-8 md:py-10">
        <BrandLogo variant="full" className="mx-auto" />

        <div className="mt-6 rounded-[1.75rem] border bg-card p-6 shadow-xl shadow-primary/5 md:p-8">
          <h1 className="text-center text-2xl md:text-3xl">Ingresa a tu portal</h1>
          <Suspense
            fallback={
              <p role="status" className="mt-6 text-center text-sm text-muted-foreground">
                Cargando…
              </p>
            }
          >
            <LoginFormLoader />
          </Suspense>
        </div>

        <Link
          href={ADMIN_LOGIN_PATH}
          className="mx-auto mt-5 inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-sm text-muted-foreground underline-offset-4 hover:text-primary hover:underline"
        >
          Ingreso administración
        </Link>
      </main>
      <SiteFooter />
      {/* El ingreso del residente también queda cubierto sin conexión. */}
      <ServiceWorkerRegistration />
    </div>
  );
}
