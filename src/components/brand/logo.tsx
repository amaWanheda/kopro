import Link from "next/link";

import { cn } from "@/lib/utils";

/** Isotipo: una casita formada por dos bloques pastel. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 40 40"
      aria-hidden="true"
      className={cn("size-9 shrink-0", className)}
    >
      <rect width="40" height="40" rx="12" fill="var(--lavender)" />
      <path
        d="M9 19.5 20 10l11 9.5V29a2 2 0 0 1-2 2h-5.5v-7h-7v7H11a2 2 0 0 1-2-2v-9.5Z"
        fill="var(--primary)"
      />
      <circle cx="29" cy="12" r="4" fill="var(--peach)" />
    </svg>
  );
}

export function Logo({
  href = "/",
  className,
}: {
  href?: string;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={cn("flex items-center gap-2.5 rounded-xl", className)}
      aria-label="Kopro, inicio"
    >
      <LogoMark />
      <span className="font-serif text-2xl font-semibold tracking-tight">
        Kopro
      </span>
    </Link>
  );
}
