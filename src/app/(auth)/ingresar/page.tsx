import Link from "next/link";

import { Logo } from "@/components/brand/logo";

import { LoginForm } from "./login-form";

export const metadata = { title: "Ingresar" };

export default function LoginPage() {
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-10">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <div className="absolute -top-24 -left-24 size-96 rounded-full bg-lavender blur-3xl" />
        <div className="absolute -right-24 -bottom-24 size-96 rounded-full bg-mint blur-3xl" />
        <div className="absolute top-1/3 right-1/4 size-64 rounded-full bg-peach/60 blur-3xl" />
      </div>

      <div className="relative w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <Logo />
        </div>
        <div className="rounded-[1.75rem] border bg-card/90 p-6 shadow-xl shadow-primary/5 backdrop-blur md:p-8">
          <h1 className="text-center text-3xl font-medium">Bienvenido</h1>
          <p className="mt-2 text-center text-sm text-muted-foreground">
            Te enviaremos un código por WhatsApp para ingresar.
          </p>
          <LoginForm />
        </div>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          ¿Eres de la administración?{" "}
          <Link href="/admin" className="font-semibold text-primary hover:underline">
            Ir al panel
          </Link>
        </p>
      </div>
    </div>
  );
}
