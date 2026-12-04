import { createHash, randomBytes } from "node:crypto";
import { db, type Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";

export const GRACE_HOURS = [24, 0, 1, 72] as const;
const TOKEN = /^cpk_[A-Za-z0-9_-]{43}$/;

// Секрет має 256 біт ентропії, тому повільний hash не потрібен.
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const liveCredentials = (now = new Date()) => ({
  revokedAt: null,
  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
});

/**
 * Перший випуск і ротація. Викликати після lockInstance.
 * Попередній чинний ключ живе ще graceHours; 0 відкликає всі одразу.
 */
export async function issueCredential(tx: Tx, instanceId: string, graceHours: number) {
  const now = new Date();
  // Позаминулі ключі: одночасно чинних не більше двох.
  await tx.instanceCredential.updateMany({
    where: { instanceId, revokedAt: null, expiresAt: { not: null } },
    data: { revokedAt: now },
  });
  const { count: rotated } = await tx.instanceCredential.updateMany({
    where: { instanceId, revokedAt: null, expiresAt: null },
    data: graceHours ? { expiresAt: new Date(now.getTime() + graceHours * 3_600_000) } : { revokedAt: now },
  });
  const token = `cpk_${randomBytes(32).toString("base64url")}`;
  const { id } = await tx.instanceCredential.create({
    data: { instanceId, hash: hashToken(token), prefix: token.slice(0, 10) },
  });
  return { id, token, rotated: rotated > 0 };
}

export async function revokeCredential(tx: Tx, instanceId: string, id: string) {
  const { count } = await tx.instanceCredential.updateMany({
    where: { id, instanceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (!count) throw new UserError("ключ не знайдено або вже відкликано");
}

/** Instance визначається лише за credential. Token ніколи не логувати. */
export async function authenticateInstance(token: string) {
  if (!TOKEN.test(token)) return null;
  const found = await db.instanceCredential.findFirst({
    where: {
      hash: hashToken(token),
      ...liveCredentials(),
      instance: { status: "ACTIVE", customer: { status: "ACTIVE" } },
    },
    select: { instance: { select: { id: true, customerId: true, productId: true } } },
  });
  return found?.instance ?? null;
}

/** C-T02: заявлений клієнтом instanceId лише звіряється, нічого не обирає. */
export async function authorizeInstance(token: string, claimedInstanceId?: string) {
  const instance = await authenticateInstance(token);
  if (!instance) return { ok: false as const, status: 401 as const };
  if (claimedInstanceId !== undefined && claimedInstanceId !== instance.id) {
    return { ok: false as const, status: 403 as const };
  }
  return { ok: true as const, instance };
}
