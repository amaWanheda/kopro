"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { OTP_CHALLENGE_COOKIE, OTP_CONFIG } from "@/config/auth";
import { identifySchema, otpSchema, resendSchema } from "@/lib/validation/login";
import { getOtpDeps, logLoginFailure } from "@/server/auth/login-service";
import { requestOtp, resendOtp, verifyOtp } from "@/server/auth/otp";
import { recordResidentLogin } from "@/server/auth/resident-login";
import {
  createSupabaseServerClient,
  establishSession,
  prepareResidentAuthUser,
} from "@/server/auth/supabase";

/*
 * Acciones públicas del ingreso: no hay sesión todavía, así que la protección
 * es Zod en toda entrada, límites de envío e intentos en `otp.ts`, y la misma
 * respuesta exista o no el residente.
 */

export type LoginActionResult = { ok: true } | { ok: false; error: string };

const SEND_ERROR = "No pudimos enviar el código. Intenta de nuevo en unos minutos.";

async function setChallengeCookie(challengeId: string): Promise<void> {
  const store = await cookies();
  store.set(OTP_CHALLENGE_COOKIE, challengeId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/ingresar",
    maxAge: OTP_CONFIG.ttlMinutes * 60,
  });
}

async function readChallengeCookie(): Promise<string | null> {
  return (await cookies()).get(OTP_CHALLENGE_COOKIE)?.value ?? null;
}

/** Paso 1: cédula + torre + apartamento. */
export async function requestCodeAction(input: unknown): Promise<LoginActionResult> {
  const parsed = identifySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Revisa los datos." };
  }
  try {
    const result = await requestOtp(getOtpDeps(), parsed.data);
    await setChallengeCookie(result.challengeId);
    return { ok: true };
  } catch (error) {
    logLoginFailure("requestOtp", error);
    return { ok: false, error: SEND_ERROR };
  }
}

/** Reenvío del código, por WhatsApp o por SMS. */
export async function resendCodeAction(input: unknown): Promise<LoginActionResult> {
  const parsed = resendSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Canal no válido." };

  const challengeId = await readChallengeCookie();
  if (!challengeId) return { ok: false, error: "El código venció. Vuelve a escribir tus datos." };
  try {
    const result = await resendOtp(getOtpDeps(), challengeId, parsed.data.channel);
    if (result.status === "sent") await setChallengeCookie(result.challengeId);
    return { ok: true };
  } catch (error) {
    logLoginFailure("resendOtp", error);
    return { ok: false, error: SEND_ERROR };
  }
}

const VERIFY_ERRORS = {
  invalid: "El código no es correcto.",
  expired: "El código venció. Pide uno nuevo.",
  locked: "Superaste los intentos permitidos. Pide un código nuevo.",
} as const;

/** Paso 2: el código. Si es correcto abre la sesión y lleva al portal. */
export async function verifyCodeAction(input: unknown): Promise<LoginActionResult> {
  const parsed = otpSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Código inválido." };
  }
  const challengeId = await readChallengeCookie();
  if (!challengeId) return { ok: false, error: VERIFY_ERRORS.expired };

  try {
    const deps = getOtpDeps();
    const result = await verifyOtp(deps, challengeId, parsed.data.code);
    if (!result.ok) return { ok: false, error: VERIFY_ERRORS[result.reason] };

    const { userId, tokenHash } = await prepareResidentAuthUser(result);
    await recordResidentLogin(deps.db, { ...result, authUserId: userId, now: deps.now() });
    await establishSession(tokenHash);
    (await cookies()).delete({ name: OTP_CHALLENGE_COOKIE, path: "/ingresar" });
  } catch (error) {
    logLoginFailure("verifyOtp", error);
    return { ok: false, error: "No pudimos completar el ingreso. Pide un código nuevo." };
  }
  redirect("/portal");
}

/** Cerrar sesión del residente. */
export async function signOutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect("/ingresar");
}
