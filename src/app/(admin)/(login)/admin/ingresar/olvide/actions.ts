"use server";

import { after } from "next/server";

import { passwordResetRequestSchema, RESET_REQUESTED_MESSAGE } from "@/lib/validation/password";
import { getClientIp } from "@/server/auth/client-ip";
import { getLoginDeps, logLoginFailure } from "@/server/auth/login-service";
import { requestPasswordReset } from "@/server/auth/password-reset";
import { getLinkSettings } from "@/server/auth/staff-auth";
import { getMailer } from "@/server/mail";

/**
 * Acción pública. Ante un correo con formato válido responde siempre lo mismo,
 * exista o no, y el envío ocurre después de responder.
 */
export async function requestPasswordResetAction(
  input: unknown,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const parsed = passwordResetRequestSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Escribe un correo válido." };
  }
  try {
    const message = await requestPasswordReset(
      {
        ...getLoginDeps(),
        mailer: getMailer(),
        settings: getLinkSettings(),
        defer: (task) => after(task),
        onDeferredError: (error) => logLoginFailure("passwordResetEmail", error),
      },
      parsed.data.email,
      await getClientIp(),
    );
    return { ok: true, message };
  } catch (error) {
    logLoginFailure("passwordResetRequest", error);
    return { ok: true, message: RESET_REQUESTED_MESSAGE };
  }
}
