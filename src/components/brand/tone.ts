import type { Tone } from "@/config/sections";

/** Clases de fondo y tinta para cada tono pastel. */
export const toneClasses: Record<Tone, { bg: string; ink: string }> = {
  lavender: { bg: "bg-lavender", ink: "text-lavender-ink" },
  mint: { bg: "bg-mint", ink: "text-mint-ink" },
  peach: { bg: "bg-peach", ink: "text-peach-ink" },
  sky: { bg: "bg-sky", ink: "text-sky-ink" },
  butter: { bg: "bg-butter", ink: "text-butter-ink" },
  rose: { bg: "bg-rose", ink: "text-rose-ink" },
};
