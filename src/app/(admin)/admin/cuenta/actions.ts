"use server";

import { headers } from "next/headers";

import { LOGIN_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { runStaffAction } from "@/server/admin-action";
import { getClientIp } from "@/server/auth/client-ip";
import { getLoginDeps } from "@/server/auth/login-service";
import { changeOwnPassword } from "@/server/auth/password-reset";
import { getAuth } from "@/server/auth/staff-auth";
import { changePasswordWithAuth } from "@/server/auth/staff-login";
import { findStaffMember } from "@/server/auth/staff-members";

/** Cualquier usuario de la administración (también el portero) cambia su propia contraseña (pide la actual). */
export async function changeOwnPasswordAction(input: unknown): Promise<ActionResult> {
  return runStaffAction(
    "changeOwnPassword",
    LOGIN_ROLES,
    async ({ db, session }) => {
      const user = await findStaffMember(db, session.authUserId);
      if (!user) throw new Error("Usuario de la sesión sin staff_members.");
      const requestHeaders = await headers();
      await changeOwnPassword(
        {
          ...getLoginDeps(),
          changePassword: (current, next) => changePasswordWithAuth(getAuth(), requestHeaders, current, next),
        },
        { authUserId: user.userId, email: user.email, projectId: session.projectId },
        input,
        await getClientIp(),
      );
      return null;
    },
    { refreshPage: false },
  );
}
