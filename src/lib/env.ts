import { z } from "zod";

const schema = z
  .object({
    DATABASE_URL: z.string().startsWith("postgres"),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    // Ed25519 private key (PEM) для підпису entitlements. Без нього адмінка працює, а endpoint відповідає 503.
    ENTITLEMENT_SIGNING_KEY_FILE: z.string().optional(),
    ENTITLEMENT_SIGNING_KID: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/).optional(),
    NODE_ENV: z.string().default("development"),
    // Через кому. Кожен префікс закінчується "/", інакше ghcr.io/org пропустив би ghcr.io/org-evil.
    // Порожній список відхиляє всі образи.
    ALLOWED_IMAGE_PREFIXES: z
      .string()
      .default("")
      .transform((v) => v.split(",").map((p) => p.trim()).filter(Boolean))
      .pipe(z.array(z.string().regex(/^[a-z0-9.-]+(:\d+)?\/([a-z0-9._-]+\/)*$/, "префікс має закінчуватися /"))),
  })
  .refine(
    (v) => {
      const url = new URL(v.BETTER_AUTH_URL);
      return url.protocol === "https:" || ["localhost", "127.0.0.1"].includes(url.hostname);
    },
    { message: "BETTER_AUTH_URL: http дозволений лише для localhost", path: ["BETTER_AUTH_URL"] },
  );

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Лише назви змінних і причини, без значень.
  const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  throw new Error(`Некоректні змінні середовища: ${problems}`);
}

export const env = parsed.data;
export const appOrigin = new URL(env.BETTER_AUTH_URL).origin;
