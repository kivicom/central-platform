import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../../lib/db";
import { recordAudit } from "../audit/record";
import { auth, MIN_PASSWORD_LENGTH } from "./auth";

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
