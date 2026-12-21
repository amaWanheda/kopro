import * as Sentry from "@sentry/nextjs";

import { initSentry } from "@/lib/sentry/options";

// Sin Session Replay ni widget de feedback: grabarían la pantalla con datos personales.
initSentry(process.env.NEXT_PUBLIC_SENTRY_DSN, Sentry.init);

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
