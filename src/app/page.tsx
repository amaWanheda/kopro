import Link from "next/link";
import {
  ArrowRight,
  BellRing,
  Check,
  CreditCard,
  FileSpreadsheet,
  Lock,
  ReceiptText,
  ShieldCheck,
  Smartphone,
} from "lucide-react";

import { Logo } from "@/components/brand/logo";
import { moduleIcons } from "@/components/brand/module-icon";
import { toneClasses } from "@/components/brand/tone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MODULES, MODULE_KEYS, type Tone } from "@/config/modules";
import { formatCOP } from "@/lib/money";
import { cn } from "@/lib/utils";

const features: { title: string; text: string; icon: typeof CreditCard; tone: Tone }[] = [
  {
    title: "Pago por PSE en minutos",
    text: "El residente consulta su saldo y paga desde el celular, sin filas ni consignaciones.",
    icon: CreditCard,
    tone: "mint",
  },
  {
    title: "Comprobante automático",
    text: "Cada pago aprobado genera su comprobante y llega por WhatsApp o correo.",
    icon: ReceiptText,
    tone: "lavender",
  },
  {
    title: "Ingreso sin contraseñas",
    text: "Código de un solo uso por WhatsApp o SMS con tu cédula y tu número de apartamento.",
    icon: Smartphone,
    tone: "sky",
  },
  {
    title: "Exportación contable",
    text: "Descarga los pagos del periodo en Excel, listos para tu contador.",
    icon: FileSpreadsheet,
    tone: "butter",
  },
  {
    title: "Recordatorios amables",
    text: "Avisos de vencimiento y estados de cuenta sin perseguir a nadie.",
    icon: BellRing,
    tone: "peach",
  },
  {
    title: "Datos protegidos",
    text: "Cada conjunto ve solo su información. Cumplimos la Ley 1581 de Habeas Data.",
    icon: ShieldCheck,
    tone: "rose",
  },
];

const steps = [
  { n: "01", title: "Ingresa", text: "Con tu cédula y tu apartamento recibes un código por WhatsApp." },
  { n: "02", title: "Revisa tu saldo", text: "Ves la cuota del mes y lo que tengas pendiente." },
  { n: "03", title: "Paga y listo", text: "Pagas por PSE y el comprobante te llega al instante." },
];

export default function HomePage() {
  return (
    <div className="relative overflow-hidden">
      <BackgroundBlobs />

      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-5 md:px-8">
        <Logo />
        <nav className="hidden items-center gap-8 text-sm font-medium text-muted-foreground md:flex">
          <a href="#funciones" className="hover:text-foreground">Funciones</a>
          <a href="#como-funciona" className="hover:text-foreground">Cómo funciona</a>
          <a href="#modulos" className="hover:text-foreground">Módulos</a>
        </nav>
        <div className="flex items-center gap-2">
          <Button asChild variant="ghost" className="hidden sm:inline-flex">
            <Link href="/admin">Administración</Link>
          </Button>
          <Button asChild>
            <Link href="/ingresar">Ingresar</Link>
          </Button>
        </div>
      </header>

      <main className="relative z-10">
        {/* Hero */}
        <section className="mx-auto grid w-full max-w-6xl items-center gap-12 px-5 pt-8 pb-20 md:grid-cols-[1.1fr_0.9fr] md:px-8 md:pt-16 md:pb-28">
          <div className="animate-in fade-in slide-in-from-bottom-3 duration-700">
            <Badge variant="lavender" className="mb-5 px-3 py-1">
              Propiedad horizontal · Ley 675 de 2001
            </Badge>
            <h1 className="text-[2.6rem] leading-[1.05] font-medium text-balance sm:text-6xl">
              La vida en tu conjunto,{" "}
              <em className="font-normal text-primary">más simple.</em>
            </h1>
            <p className="mt-5 max-w-xl text-lg text-pretty text-muted-foreground">
              Kopro reúne pagos en línea, comprobantes y comunicación con los
              residentes en una plataforma clara, bonita y fácil de usar desde
              cualquier celular.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button asChild size="lg">
                <Link href="/ingresar">
                  Soy residente <ArrowRight />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link href="/admin">Soy administrador</Link>
              </Button>
            </div>
            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
              {["Sin instalar nada", "Funciona en el celular", "Pagos por PSE"].map((t) => (
                <li key={t} className="flex items-center gap-2">
                  <span className="grid size-5 place-items-center rounded-full bg-mint text-mint-ink">
                    <Check className="size-3" />
                  </span>
                  {t}
                </li>
              ))}
            </ul>
          </div>

          <PhonePreview />
        </section>

        {/* Funciones */}
        <section id="funciones" className="mx-auto w-full max-w-6xl scroll-mt-20 px-5 py-16 md:px-8">
          <SectionTitle
            eyebrow="Funciones"
            title="Todo lo que tu administración necesita"
            text="Pensado para administradores, consejo, contadores y residentes."
          />
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <div
                key={f.title}
                className="group rounded-2xl border bg-card p-6 transition-all hover:-translate-y-0.5 hover:shadow-lg hover:shadow-primary/5"
              >
                <span
                  className={cn(
                    "grid size-11 place-items-center rounded-xl",
                    toneClasses[f.tone].bg,
                    toneClasses[f.tone].ink,
                  )}
                >
                  <f.icon className="size-5" />
                </span>
                <h3 className="mt-5 text-xl font-medium">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{f.text}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Cómo funciona */}
        <section id="como-funciona" className="mx-auto w-full max-w-6xl scroll-mt-20 px-5 py-16 md:px-8">
          <div className="rounded-[2rem] bg-lavender/60 px-6 py-12 md:px-12">
            <SectionTitle eyebrow="Para residentes" title="Pagar la administración en tres pasos" />
            <ol className="mt-10 grid gap-6 md:grid-cols-3">
              {steps.map((s) => (
                <li key={s.n} className="rounded-2xl bg-card/80 p-6 backdrop-blur">
                  <span className="font-serif text-4xl text-primary/40 italic">{s.n}</span>
                  <h3 className="mt-3 text-xl font-medium">{s.title}</h3>
                  <p className="mt-2 text-sm text-muted-foreground">{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Módulos */}
        <section id="modulos" className="mx-auto w-full max-w-6xl scroll-mt-20 px-5 py-16 md:px-8">
          <SectionTitle
            eyebrow="Módulos"
            title="Empieza con pagos, crece cuando quieras"
            text="Cada conjunto activa solo lo que necesita."
          />
          <div className="mt-10 grid grid-cols-2 gap-3 md:grid-cols-4">
            {MODULE_KEYS.map((key) => {
              const m = MODULES[key];
              const Icon = moduleIcons[key];
              return (
                <div key={key} className="rounded-2xl border bg-card p-4">
                  <div className="flex items-center justify-between">
                    <span
                      className={cn(
                        "grid size-9 place-items-center rounded-lg",
                        toneClasses[m.tone].bg,
                        toneClasses[m.tone].ink,
                      )}
                    >
                      <Icon className="size-4" />
                    </span>
                    {m.tier === "futuro" ? (
                      <Badge variant="outline" className="text-muted-foreground">Pronto</Badge>
                    ) : m.tier === "opcion-2" ? (
                      <Lock className="size-3.5 text-muted-foreground" aria-label="Plan completo" />
                    ) : null}
                  </div>
                  <p className="mt-3 font-semibold">{m.name}</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{m.description}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* CTA */}
        <section className="mx-auto w-full max-w-6xl px-5 pt-8 pb-20 md:px-8">
          <div className="relative overflow-hidden rounded-[2rem] bg-primary px-6 py-12 text-center text-primary-foreground md:px-12">
            <div className="absolute -top-16 -left-10 size-56 rounded-full bg-white/10 blur-2xl" />
            <div className="absolute -right-10 -bottom-20 size-64 rounded-full bg-peach/30 blur-3xl" />
            <h2 className="relative text-3xl font-medium text-balance md:text-4xl">
              Lleva tu conjunto a Kopro
            </h2>
            <p className="relative mx-auto mt-3 max-w-lg text-primary-foreground/80">
              Mira cómo se ve el panel de administración y el portal del residente.
            </p>
            <div className="relative mt-7 flex flex-col justify-center gap-3 sm:flex-row">
              <Button asChild size="lg" variant="secondary">
                <Link href="/admin">Ver panel de administración</Link>
              </Button>
              <Button asChild size="lg" variant="outline" className="border-white/30 bg-transparent text-primary-foreground hover:bg-white/10 hover:text-primary-foreground">
                <Link href="/portal">Ver portal del residente</Link>
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 border-t">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-4 px-5 py-8 text-sm text-muted-foreground md:flex-row md:px-8">
          <Logo />
          <p className="text-center md:text-right">
            © 2026 Kopro. Hecho por Juan Rodríguez.
            <br />
            Todos los derechos reservados.
          </p>
        </div>
      </footer>
    </div>
  );
}

function SectionTitle({ eyebrow, title, text }: { eyebrow: string; title: string; text?: string }) {
  return (
    <div className="max-w-2xl">
      <p className="text-xs font-semibold tracking-[0.18em] text-primary uppercase">{eyebrow}</p>
      <h2 className="mt-3 text-3xl font-medium text-balance md:text-4xl">{title}</h2>
      {text ? <p className="mt-3 text-muted-foreground">{text}</p> : null}
    </div>
  );
}

function BackgroundBlobs() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[44rem]">
      <div className="absolute -top-32 -left-24 size-[28rem] rounded-full bg-lavender blur-3xl" />
      <div className="absolute top-20 right-[-8rem] size-[26rem] rounded-full bg-mint/80 blur-3xl" />
      <div className="absolute top-[22rem] left-1/3 size-[20rem] rounded-full bg-peach/60 blur-3xl" />
    </div>
  );
}

/** Vista previa del portal del residente dentro de un teléfono. */
function PhonePreview() {
  return (
    <div className="relative mx-auto w-full max-w-[20rem] animate-in fade-in zoom-in-95 duration-700">
      <div className="rounded-[2.6rem] border-[10px] border-foreground/90 bg-background p-4 shadow-2xl shadow-primary/20">
        <div className="mx-auto mb-4 h-1.5 w-16 rounded-full bg-foreground/15" />
        <p className="text-xs text-muted-foreground">Hola, Laura 👋</p>
        <p className="font-serif text-lg">Torre 4 · Apto 802</p>

        <div className="mt-4 rounded-2xl bg-gradient-to-br from-lavender via-sky to-mint p-4">
          <p className="text-xs font-medium text-lavender-ink">Saldo a pagar</p>
          <p className="mt-1 font-serif text-3xl font-semibold">{formatCOP(373000)}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">Vence el 20 de diciembre</p>
          <div className="mt-4 rounded-full bg-primary py-2 text-center text-sm font-semibold text-primary-foreground">
            Pagar con PSE
          </div>
        </div>

        <div className="mt-4 grid grid-cols-3 gap-2 text-center text-[11px] font-medium">
          {(
            [
              ["Comprobantes", "bg-butter"],
              ["Reservas", "bg-sky"],
              ["PQR", "bg-rose"],
            ] as const
          ).map(([label, bg]) => (
            <div key={label} className={cn("rounded-xl px-1 py-3", bg)}>
              {label}
            </div>
          ))}
        </div>

        <div className="mt-4 space-y-2">
          {["Noviembre", "Octubre"].map((m) => (
            <div key={m} className="flex items-center justify-between rounded-xl bg-muted px-3 py-2 text-xs">
              <span>Administración {m.toLowerCase()}</span>
              <span className="font-semibold text-mint-ink">Pagado</span>
            </div>
          ))}
        </div>
      </div>

      <div className="absolute -top-5 -left-12 hidden rounded-2xl border bg-card px-3 py-2 text-xs shadow-lg sm:flex sm:items-center sm:gap-2">
        <span className="grid size-6 place-items-center rounded-full bg-mint text-mint-ink">
          <Check className="size-3.5" />
        </span>
        Pago aprobado
      </div>
      <div className="absolute -right-10 -bottom-5 hidden rounded-2xl border bg-card px-3 py-2 text-xs shadow-lg sm:block">
        📩 Comprobante enviado por WhatsApp
      </div>
    </div>
  );
}
