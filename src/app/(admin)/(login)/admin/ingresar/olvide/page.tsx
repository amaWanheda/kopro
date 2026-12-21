import Link from "next/link";

import { BrandLogo } from "@/components/brand/brand-logo";
import { SiteFooter } from "@/components/layout/site-footer";
import { ADMIN_LOGIN_PATH, RESIDENT_LOGIN_PATH } from "@/config/auth";

import { PasswordResetRequestForm } from "./request-form";

export const metadata = { title: "Restablecer contraseña" };

export default function ForgotPasswordPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-10">
        <div className="mb-8 flex justify-center">
          <BrandLogo variant="full" href={RESIDENT_LOGIN_PATH} />
        </div>
        <div className="rounded-[1.75rem] border bg-card/90 p-6 shadow-xl shadow-primary/5 md:p-8">
          <h1 className="text-center text-3xl">¿Olvidaste tu contraseña?</h1>
          <p className="mt-2 text-center text-sm text-muted-foreground">
            Escribe el correo con el que ingresas y te enviaremos un enlace para crear una nueva.
          </p>
          <PasswordResetRequestForm />
        </div>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          <Link href={ADMIN_LOGIN_PATH} className="font-semibold text-primary hover:underline">
            Volver al ingreso
          </Link>
        </p>
      </main>
      <SiteFooter />
    </div>
  );
}
