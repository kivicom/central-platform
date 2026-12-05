// Порядок із ТЗ: config/secrets → database → runtime → domain/TLS → health/smoke.
export const STEPS = ["preflight", "secrets", "database", "migrations", "runtime", "tls", "smoke"] as const;
export type Step = (typeof STEPS)[number];
