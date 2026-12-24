import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Campos de fecha y hora: Safari de iOS les da un ancho mínimo propio e ignora
 * `width`/`min-width` mientras tengan la apariencia nativa, y el campo se sale de
 * su columna. Sin apariencia nativa respetan el ancho; el toque sigue abriendo el
 * selector del sistema. iOS además centra el valor y lo deja sin alto si está vacío.
 */
const DATE_LIKE_TYPES = new Set(["date", "month", "week", "time", "datetime-local"]);

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-4 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 lg:text-sm",
        "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40",
        "aria-invalid:border-destructive aria-invalid:ring-destructive/20",
        type !== undefined &&
          DATE_LIKE_TYPES.has(type) &&
          "max-w-full appearance-none [&::-webkit-date-and-time-value]:min-h-[1.5em] [&::-webkit-date-and-time-value]:text-left",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
