"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { getLoginDeps, logLoginFailure } from "@/server/auth/login-service";
import { InvalidResetSessionError, setNewPassword } from "@/server/auth/password-reset";
import { touchStaffActivity } from "@/server/auth/staff-session";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/server/auth/supabase";
import { UserError } from "@/server/errors";

type Result = { error: string; field?: "password" | "confirm" };

/** Fija la nueva contraseña del usuario que abrió el enlace y cierra sus demás sesiones. */
export async function setNewPasswordAction(input: unknown): Promise<Result> {
  try {
    const supabase = await createSupabaseServerClient();
    const userId = await setNewPassword(
      { db: getLoginDeps().db, admin: createSupabaseAdminClient() },
      supabase,
      input,
    );
    // Sigue con la sesión del enlace: cuenta como actividad para entrar al panel.
    await touchStaffActivity(userId);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      const field = issue?.path[0] === "confirm" ? "confirm" : "password";
      return { error: issue?.message ?? "Revisa la contraseña.", field };
    }
    if (error instanceof UserError) return { error: error.message, field: "password" };
    if (error instanceof InvalidResetSessionError) {
      return { error: "El enlace venció o ya se usó. Pide uno nuevo." };
    }
    logLoginFailure("setNewPassword", error);
    return { error: "No pudimos guardar la contraseña. Intenta de nuevo." };
  }
  redirect("/admin");
}
