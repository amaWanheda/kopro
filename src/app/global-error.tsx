"use client";

import * as Sentry from "@sentry/nextjs";
import NextError from "next/error";
import { useEffect } from "react";

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="es-CO">
      <body>
        {/* `NextError` es el componente de error por defecto de Next. */}
        <NextError statusCode={0} />
      </body>
    </html>
  );
}
