import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../../lib/db";
import { recordAudit } from "../audit/record";
import { auth, MIN_PASSWORD_LENGTH } from "./auth";

export const OPERATOR_ACTOR = "operator-cli";

const ownerSchema = z.object({
  email: z.email().transform((v) => v.toLowerCase()),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(128),
});

export async function createOwner(input: z.input<typeof ownerSchema>): Promise<string> {
  const { email, name, password } = ownerSchema.parse(input);
  const hash = await (await auth.$context).password.hash(password);
  const id = randomUUID();

  await db.$transaction(async (tx) => {
    // В MVP один OWNER: випадковий повторний запуск не створить другого.
    if (await tx.user.count({ where: { role: "OWNER" } })) throw new Error("OWNER вже існує");
    await tx.user.create({
      data: {
        id,
        email,
        name,
        role: "OWNER",
        emailVerified: true,
        accounts: { create: { id: randomUUID(), accountId: id, providerId: "credential", password: hash } },
      },
    });
    await recordAudit({ action: "cli.owner_create", actorType: "SYSTEM", targetType: "user", targetId: id }, tx);
  }, { isolationLevel: "Serializable" });

  return id;
}

/** Крайній випадок: втрачені телефон і резервні коди. */
export async function resetMfa(email: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const user = await tx.user.findUniqueOrThrow({ where: { email: email.toLowerCase() } });
    await tx.twoFactor.deleteMany({ where: { userId: user.id } });
    await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: false } });
    await recordAudit({ action: "cli.mfa_reset", actorType: "SYSTEM", targetType: "user", targetId: user.id }, tx);
  });
}

const passwordSchema = z.string().min(MIN_PASSWORD_LENGTH).max(128);

/** Ключі rate limit мають вигляд `<ip><path>`, тож лічильники входу чистимо за шляхом. */
const LOCKOUT_PATHS = ["/sign-in/email", "/two-factor/", "/change-password"];

/**
 * Скидання пароля OWNER без доступу до БД. Політика пароля та хеш такі самі, як у звичайній зміні.
 * Відкликає всі сесії, чистить лічильники блокування входу, за прапорцем скидає й MFA.
 */
export async function resetOwnerPassword(
  email: string,
  newPassword: string,
  { resetMfa: alsoResetMfa = false }: { resetMfa?: boolean } = {},
): Promise<string> {
  const password = passwordSchema.parse(newPassword);
  const hash = await (await auth.$context).password.hash(password);

  return db.$transaction(async (tx) => {
    const user = await tx.user.findFirst({ where: { email: email.trim().toLowerCase(), role: "OWNER" } });
    if (!user) throw new Error("OWNER з таким email не знайдено");
    const { count } = await tx.account.updateMany({
      where: { userId: user.id, providerId: "credential" },
      data: { password: hash },
    });
    if (!count) throw new Error("OWNER з таким email не знайдено");

    const { count: revokedCount } = await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.rateLimit.deleteMany({ where: { OR: LOCKOUT_PATHS.map((path) => ({ key: { contains: path } })) } });
    await tx.verification.deleteMany({ where: { value: user.id } });

    const audit = { actorType: "SYSTEM", actorId: OPERATOR_ACTOR, targetType: "user", targetId: user.id } as const;
    if (alsoResetMfa) {
      await tx.twoFactor.deleteMany({ where: { userId: user.id } });
      await tx.totpUse.deleteMany({ where: { userId: user.id } });
      await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: false } });
      await recordAudit({ ...audit, action: "cli.mfa_reset", metadata: { reason: "with_password_reset" } }, tx);
    }
    await recordAudit(
      { ...audit, action: "cli.password_reset", metadata: { revokedCount, mode: alsoResetMfa ? "password_and_mfa" : "password" } },
      tx,
    );
    return user.id;
  });
}
