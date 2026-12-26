import { dataPolicy, formatPolicyDate, type DataPolicyBlock } from "@/config/data-policy";
import { cn } from "@/lib/utils";

function Block({ block }: { block: DataPolicyBlock }) {
  if (block.type === "paragraph") return <p>{block.text}</p>;
  return (
    <ul className="list-disc space-y-1.5 pl-5">
      {block.items.map((item) => (
        <li key={`${item.label ?? ""}${item.text}`}>
          {item.label ? <strong className="font-semibold text-foreground">{item.label}</strong> : null}
          {item.label ? " " : null}
          {item.text}
        </li>
      ))}
    </ul>
  );
}

/** «Borrador pendiente de aprobación», mientras la política no tenga fecha de vigencia. */
export function DataPolicyDraftNotice({ className }: { className?: string }) {
  if (dataPolicy.effectiveFrom) return null;
  return (
    <p className={cn("rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900", className)}>
      Borrador pendiente de aprobación
    </p>
  );
}

/** Versión y fecha de vigencia de la política. */
export function DataPolicyVersion({ className }: { className?: string }) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      Versión {dataPolicy.version}
      {" · "}
      {dataPolicy.effectiveFrom
        ? `Rige desde el ${formatPolicyDate(dataPolicy.effectiveFrom)}`
        : "Borrador pendiente de aprobación"}
    </p>
  );
}

/**
 * Texto completo de la política de tratamiento de datos, desde la configuración
 * del cliente. Lo usan la página pública y la pantalla de autorización.
 */
export function DataPolicyContent({ className }: { className?: string }) {
  return (
    <div className={cn("space-y-6 text-sm leading-relaxed text-foreground/90 md:text-base", className)}>
      {dataPolicy.sections.map((section) => (
        <section key={section.title} className="space-y-3">
          <h2 className="text-lg font-semibold text-foreground md:text-xl">{section.title}</h2>
          {section.blocks.map((block, i) => (
            <Block key={i} block={block} />
          ))}
        </section>
      ))}
    </div>
  );
}
