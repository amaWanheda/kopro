import * as Sentry from "@sentry/nextjs";

import { initSentry } from "@/lib/sentry/options";

initSentry(process.env.NEXT_PUBLIC_SENTRY_DSN, Sentry.init);
