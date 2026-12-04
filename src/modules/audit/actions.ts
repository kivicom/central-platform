export const AUDIT_ACTIONS = [
  "auth.sign_in",
  "auth.password_accepted",
  "auth.mfa_verify",
  "auth.backup_code_verify",
  "auth.mfa_setup_start",
  "auth.mfa_enabled",
  "auth.sign_out",
  "auth.password_change",
  "auth.sessions_revoke",
  "user.profile_update",
  "product.register",
  "product.version_publish",
  "product.archive",
  "product.restore",
  "cli.owner_create",
  "cli.mfa_reset",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
