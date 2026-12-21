"use server";

import { STAFF_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { runStaffAction } from "@/server/admin-action";
import { getClientIp } from "@/server/auth/client-ip";
import { getLoginDeps } from "@/server/auth/login-service";
import { changeOwnPassword } from "@/server/auth/password-reset";
import { createSupabaseServerClient, verifyStaffPassword } from "@/server/auth/supabase";

/** Cualquier usuario de la administración cambia su propia contraseña (pide la actual). */
export async function changeOwnPasswordAction(input: unknown): Promise<ActionResult> {
  return runStaffAction(
    "changeOwnPassword",
    STAFF_ROLES,
    async () => {
      await changeOwnPassword(
        { ...getLoginDeps(), verifyPassword: verifyStaffPassword },
        await createSupabaseServerClient(),
        input,
        await getClientIp(),
      );
      return null;
    },
    { refreshPage: false },
  );
}
