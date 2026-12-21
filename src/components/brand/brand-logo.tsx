import Image from "next/image";
import Link from "next/link";

import { brand, type LogoVariant } from "@/config/brand";
import { cn } from "@/lib/utils";

const VARIANTS: Record<LogoVariant, { width: string; image: string; sizes: string }> = {
  full: {
    width: "w-[280px] md:w-[380px]",
    // El archivo no es transparente: trae un filo gris a la izquierda y un blanco
    // algo gris. Se oculta ese margen (el dibujo no llega hasta ahí) y se aclara para que se funda con la página.
    image: "brightness-[1.03] [clip-path:inset(4%_0.7%_4%_0.7%)]",
    sizes: "(min-width: 768px) 380px, 280px",
  },
  compact: { width: "w-14", image: "", sizes: "128px" },
};

/**
 * Logo de la marca, siempre sobre fondo claro. `full` trae el lema y los servicios,
 * para los ingresos; `compact` es transparente, para dentro de los portales.
 */
export function BrandLogo({
  variant,
  href,
  className,
  unoptimized = false,
}: {
  variant: LogoVariant;
  href?: string;
  /** Para cambiar el ancho; el alto sigue la proporción del archivo. */
  className?: string;
  /** Sirve el archivo tal cual (sin /_next/image), p. ej. para que el service worker lo guarde. */
  unoptimized?: boolean;
}) {
  const { src, alt, width, height } = brand.logos[variant];
  const styles = VARIANTS[variant];
  const image = (
    <Image
      src={src}
      alt={alt}
      width={width}
      height={height}
      loading="eager"
      unoptimized={unoptimized}
      sizes={styles.sizes}
      className={cn("h-auto w-full", styles.image)}
    />
  );

  const classes = cn("block max-w-full shrink-0", styles.width, className);
  return href ? (
    <Link href={href} aria-label={`${brand.name}, inicio`} className={cn("rounded-lg", classes)}>
      {image}
    </Link>
  ) : (
    <span className={classes}>{image}</span>
  );
}
