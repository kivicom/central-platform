/**
 * Відкриті HTTP endpoints Better Auth. Все поза списком — 404, тому нові
 * endpoints після оновлення бібліотеки не з'являться самі.
 */
export const ALLOWED_AUTH_ENDPOINTS = new Set([
  "GET /api/auth/get-session",
  "POST /api/auth/sign-in/email",
  "POST /api/auth/sign-out",
  "POST /api/auth/change-password",
  "POST /api/auth/two-factor/enable",
  "POST /api/auth/two-factor/verify-totp",
  "POST /api/auth/two-factor/verify-backup-code",
]);

export function isAllowedAuthRequest(request: Request): boolean {
  return ALLOWED_AUTH_ENDPOINTS.has(`${request.method} ${new URL(request.url).pathname}`);
}
