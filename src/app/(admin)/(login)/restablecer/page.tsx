import { io } from "next/cache";
import { cookies } from "next/headers";
import Link from "next/link";

import { BrandLogo } from "@/components/brand/brand-logo";
import { SiteFooter } from "@/components/layout/site-footer";
import { ADMIN_FORGOT_PASSWORD_PATH, PASSWORD_LINK_COOKIE, RESIDENT_LOGIN_PATH } from "@/config/auth";
import { getDb } from "@/db/client";
import { getPasswordLinkUser } from "@/server/auth/password-reset";

import { NewPasswordForm } from "./new-password-form";

// El enlace se lee en cada petición (cookie).
export const instant = false;

export const metadata = { title: "Nueva contraseña" };

/** Se llega desde el enlace del correo (`/restablecer/confirmar`), que deja el token en una cookie. */
export default async function PasswordResetPage() {
  const token = (await cookies()).get(PASSWORD_LINK_COOKIE)?.value ?? "";
  // La vigencia depende de la hora: solo al atender la petición.
  await io();
  const user = token ? await getPasswordLinkUser(getDb(), token, new Date()) : null;

  return (
    <div className="flex min-h-dvh flex-col">
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-10">
        <div className="mb-8 flex justify-center">
          <BrandLogo variant="full" href={RESIDENT_LOGIN_PATH} />
        </div>
        <div className="rounded-[1.75rem] border bg-card/90 p-6 shadow-xl shadow-primary/5 md:p-8">
          {user ? (
            <>
              <h1 className="text-center text-3xl">
                {user.invited ? "Crea tu contraseña" : "Nueva contraseña"}
              </h1>
              <p className="mt-2 text-center text-sm text-muted-foreground">
                {user.invited
                  ? "La usarás para entrar al panel con tu correo."
                  : "Al guardarla se cerrarán tus sesiones en otros dispositivos."}
              </p>
              <NewPasswordForm email={user.email} />
            </>
          ) : (
            <>
              <h1 className="text-center text-3xl">Enlace no válido</h1>
              <p className="mt-2 text-center text-sm text-muted-foreground">
                El enlace venció o ya se usó.
              </p>
              <p className="mt-6 text-center text-sm">
                <Link href={ADMIN_FORGOT_PASSWORD_PATH} className="font-semibold text-primary hover:underline">
                  Pedir un enlace nuevo
                </Link>
              </p>
            </>
          )}
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
