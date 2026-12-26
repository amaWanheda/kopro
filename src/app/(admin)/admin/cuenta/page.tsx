import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { ADMIN_LOGIN_PATH } from "@/config/auth";
import { LOGIN_ROLES, STAFF_ROLE_LABELS } from "@/config/roles";
import { getDb } from "@/db/client";
import { findStaffMember } from "@/server/auth/staff-members";
import { requireStaffSession } from "@/server/auth/staff-session";

import { ChangePasswordForm } from "./change-password-form";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Mi cuenta" };

/** Para cualquier usuario de la administración, también el portero. */
export default async function AccountPage() {
  const session = await requireStaffSession(LOGIN_ROLES);
  const user = await findStaffMember(getDb(), session.authUserId);
  if (!user) redirect(ADMIN_LOGIN_PATH);

  return (
    <>
      <PageHeader title="Mi cuenta" description={`${session.userName} · ${STAFF_ROLE_LABELS[session.role]}`} />
      <section className="max-w-lg rounded-2xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Cambiar contraseña</h2>
        <p className="mt-1 mb-5 text-sm text-muted-foreground">
          Ingresas con <span className="font-medium text-foreground">{user.email}</span>. Al cambiarla se
          cerrarán tus sesiones en otros dispositivos.
        </p>
        <ChangePasswordForm email={user.email} />
      </section>
    </>
  );
}
