"use server";

import { z } from "zod";

import { SUPERADMIN_ONLY } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { runProjectAction } from "@/server/admin-action";
import { getLinkSettings } from "@/server/auth/staff-auth";
import { getMailer } from "@/server/mail";
import {
  inviteStaff,
  inviteStaffSchema,
  sendStaffPasswordReset,
  updateStaff,
  updateStaffSchema,
} from "@/server/staff";

/** Crea el usuario como invitado y le envía el enlace para crear su contraseña. */
export async function inviteStaffAction(projectId: unknown, input: unknown): Promise<ActionResult> {
  return runProjectAction("inviteStaff", SUPERADMIN_ONLY, projectId, async ({ db, session }) => {
    const data = inviteStaffSchema.parse(input);
    await inviteStaff({ db, session, mailer: getMailer(), settings: getLinkSettings() }, data);
    return null;
  });
}

/** Cambia el rol y el estado. Los usuarios no se borran, se desactivan. */
export async function updateStaffAction(
  projectId: unknown,
  userId: unknown,
  input: unknown,
): Promise<ActionResult> {
  return runProjectAction("updateStaff", SUPERADMIN_ONLY, projectId, async ({ db, session }) => {
    const id = z.uuid().parse(userId);
    const data = updateStaffSchema.parse(input);
    await updateStaff({ db, session }, id, data);
    return null;
  });
}

export async function sendStaffPasswordResetAction(
  projectId: unknown,
  userId: unknown,
): Promise<ActionResult> {
  return runProjectAction("sendStaffPasswordReset", SUPERADMIN_ONLY, projectId, async ({ db, session }) => {
    const id = z.uuid().parse(userId);
    await sendStaffPasswordReset({ db, session, mailer: getMailer(), settings: getLinkSettings() }, id);
    return null;
  });
}
