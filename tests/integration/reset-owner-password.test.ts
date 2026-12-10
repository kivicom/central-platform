import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../src/lib/db";
import { auth } from "../../src/modules/auth/auth";
import { resetOwnerPassword } from "../../src/modules/auth/owner-cli";
import { Client } from "./helpers";

const email = "reset-owner@example.test";
const oldPassword = "old password for the owner 1";
const newPassword = "brand new long passphrase 2";
let userId: string;

async function seedOwner() {
  await db.user.deleteMany({ where: { email } });
  userId = randomUUID();
  const hash = await (await auth.$context).password.hash(oldPassword);
  await db.user.create({
    data: {
      id: userId,
      email,
      name: "Reset Owner",
      role: "OWNER",
      emailVerified: true,
      twoFactorEnabled: true,
      accounts: { create: { id: randomUUID(), accountId: userId, providerId: "credential", password: hash } },
      twoFactors: { create: { id: randomUUID(), secret: "enc-secret", backupCodes: "enc-codes" } },
    },
  });
}

const login = (password: string) => new Client().call("/sign-in/email", { email, password });
const lastAudit = (action: string) =>
  db.auditLog.findMany({ where: { action, targetId: userId }, orderBy: { occurredAt: "desc" } });

beforeEach(seedOwner);
afterAll(async () => {
  await db.user.deleteMany({ where: { email } });
  await db.$disconnect();
});

describe("owner:reset-password", () => {
  it("змінює пароль: новий працює, старий ні", async () => {
    await resetOwnerPassword(email.toUpperCase(), newPassword);
    expect((await login(oldPassword)).status).toBe(401);
    expect((await login(newPassword)).status).toBe(200);
  });

  it("відхиляє пароль, що не відповідає політиці", async () => {
    await expect(resetOwnerPassword(email, "short")).rejects.toThrow();
    expect((await login(oldPassword)).status).toBe(200);
  });

  it("відкликає всі сесії користувача", async () => {
    const client = new Client();
    await client.call("/sign-in/email", { email, password: oldPassword });
    await db.session.create({
      data: { id: randomUUID(), userId, token: randomUUID(), expiresAt: new Date(Date.now() + 60_000) },
    });
    expect(await db.session.count({ where: { userId } })).toBeGreaterThan(0);
    await resetOwnerPassword(email, newPassword);
    expect(await db.session.count({ where: { userId } })).toBe(0);
  });

  it("чистить блокування входу (rate limit)", async () => {
    const client = new Client();
    for (let i = 0; i < 6; i++) await client.call("/sign-in/email", { email, password: "wrong-password-value" });
    expect((await client.call("/sign-in/email", { email, password: oldPassword })).status).toBe(429);
    await resetOwnerPassword(email, newPassword);
    expect((await client.call("/sign-in/email", { email, password: newPassword })).status).toBe(200);
  });

  it("MFA залишається без прапорця", async () => {
    await resetOwnerPassword(email, newPassword);
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true);
    expect(await db.twoFactor.count({ where: { userId } })).toBe(1);
    expect(await lastAudit("cli.mfa_reset")).toHaveLength(0);
  });

  it("MFA скидається лише з прапорцем resetMfa", async () => {
    await resetOwnerPassword(email, newPassword, { resetMfa: true });
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(false);
    expect(await db.twoFactor.count({ where: { userId } })).toBe(0);
    expect(await lastAudit("cli.mfa_reset")).toHaveLength(1);
  });

  it("audit: оператор і target без секретів", async () => {
    await resetOwnerPassword(email, newPassword, { resetMfa: true });
    const rows = await lastAudit("cli.password_reset");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "SYSTEM", actorId: "operator-cli", targetType: "user", outcome: "SUCCESS" });
    const dump = JSON.stringify(await db.auditLog.findMany({ where: { targetId: userId } }));
    for (const secret of [oldPassword, newPassword, "enc-secret", "enc-codes"]) expect(dump).not.toContain(secret);
    const hash = (await db.account.findFirstOrThrow({ where: { userId } })).password!;
    expect(dump).not.toContain(hash);
  });

  it("невідомий email і не-OWNER дають однакову чисту помилку", async () => {
    const before = await db.auditLog.count();
    await expect(resetOwnerPassword("nobody@example.test", newPassword)).rejects.toThrow("OWNER з таким email не знайдено");
    await db.user.update({ where: { id: userId }, data: { role: "AUDITOR" } });
    await expect(resetOwnerPassword(email, newPassword)).rejects.toThrow("OWNER з таким email не знайдено");
    expect(await db.auditLog.count()).toBe(before);
    expect((await login(oldPassword)).status).toBe(200);
  });

  it("скрипт без TTY відмовляє й нічого не змінює", async () => {
    const run = spawnSync("npx", ["tsx", "scripts/reset-owner-password.ts", email, "--reset-mfa"], {
      input: `${newPassword}\n${newPassword}\nRESET\n`,
      encoding: "utf8",
      env: process.env,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("TTY");
    expect(run.stderr).toContain("-it");
    expect(run.stdout + run.stderr).not.toContain(newPassword);
    expect((await login(oldPassword)).status).toBe(200);
  });
});
