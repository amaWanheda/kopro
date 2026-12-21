"use server";

import { redirect } from "next/navigation";

import { ADMIN_LOGIN_PATH, LOGIN_ERROR } from "@/config/auth";
import { staffLoginSchema } from "@/lib/validation/login";
import { getClientIp } from "@/server/auth/client-ip";
import { getLoginDeps, logLoginFailure } from "@/server/auth/login-service";
import { loginStaff } from "@/server/auth/staff-login";
import { touchStaffActivity } from "@/server/auth/staff-session";
import { createSupabaseServerClient } from "@/server/auth/supabase";

/**
 * Acción pública: no hay sesión todavía. La protegen Zod, el límite de intentos
 * y un único mensaje para cualquier fallo.
 */
export async function staffLoginAction(input: unknown): Promise<{ error: string }> {
  const parsed = staffLoginSchema.safeParse(input);
  if (!parsed.success) return { error: LOGIN_ERROR };

  try {
    const supabase = await createSupabaseServerClient();
    const ok = await loginStaff(getLoginDeps(), supabase, parsed.data, await getClientIp());
    if (!ok) return { error: LOGIN_ERROR };
    const { data } = await supabase.auth.getClaims();
    if (!data?.claims.sub) return { error: LOGIN_ERROR };
    await touchStaffActivity(data.claims.sub);
  } catch (error) {
    logLoginFailure("staffLogin", error);
    return { error: LOGIN_ERROR };
  }
  redirect("/admin");
}

/** Cerrar sesión de la administración. */
export async function staffSignOutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect(ADMIN_LOGIN_PATH);
}
