import { z } from "zod";

const schema = z
  .object({
    DATABASE_URL: z.string().startsWith("postgres"),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    NODE_ENV: z.string().default("development"),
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
