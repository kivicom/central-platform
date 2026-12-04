export type SessionUser = {
  role?: string | null;
  status?: string | null;
  twoFactorEnabled?: boolean | null;
};

export type Access = "OK" | "ANONYMOUS" | "FORBIDDEN" | "MFA_REQUIRED";

/** Єдине правило доступу OWNER. Без залежностей, щоб тестувати окремо. */
export function ownerAccess(user: SessionUser | null | undefined): Access {
  if (!user) return "ANONYMOUS";
  if (user.status !== "ACTIVE" || user.role !== "OWNER") return "FORBIDDEN";
  return user.twoFactorEnabled ? "OK" : "MFA_REQUIRED";
}
