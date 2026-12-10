import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "../../src/lib/db";
import { ownerAccess } from "../../src/modules/auth/access";
import { createOwner, resetMfa } from "../../src/modules/auth/owner-cli";
import { Client, totp } from "./helpers";

const email = "owner@example.test";
const password = "correct horse battery staple";
let ownerId: string;
let uri: string;
let backupCodes: string[];

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  forbidden: () => {
    throw new Error("forbidden");
  },
}));

const guards = () => import("../../src/modules/auth/guards");
const actions = () => import("../../src/app/(admin)/account/actions");
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

function actAs(client: Client | null, origin = "http://localhost:3000") {
  request.headers = new Headers({ cookie: client?.cookieHeader() ?? "", origin });
}

/** Свіжий вхід з другим фактором. Backup code, бо TOTP-код одноразовий. */
async function signedIn() {
  const client = new Client();
  await client.call("/sign-in/email", { email, password });
  const result = await client.call("/two-factor/verify-backup-code", { code: backupCodes.pop() });
  expect(result.status).toBe(200);
  return client;
}

const audit = (action: string, outcome: "SUCCESS" | "FAILURE" = "SUCCESS") =>
  db.auditLog.count({ where: { action, outcome, targetId: ownerId } });

beforeAll(async () => {
  ownerId = await createOwner({ email, name: "Owner", password });
});
afterAll(() => db.$disconnect());

describe("реєстрація та endpoints", () => {
  it("публічна реєстрація і зайві endpoints недоступні", async () => {
    for (const path of ["/sign-up/email", "/two-factor/disable", "/update-user", "/request-password-reset"]) {
      expect((await new Client().call(path, {})).status).toBe(404);
    }
    expect(await db.user.count()).toBe(1);
  });

  it("другий OWNER не створюється", async () => {
    await expect(createOwner({ email: "two@example.test", name: "Two", password })).rejects.toThrow();
  });

  it("чужий або відсутній Origin відхиляється", async () => {
    for (const origin of ["https://evil.example", ""]) {
      const result = await new Client().call("/sign-in/email", { email, password }, { origin });
      expect(result.status).toBe(403);
    }
    expect(await db.session.count()).toBe(0);
  });

  it("неправильний пароль дає 401 і запис в audit без пароля", async () => {
    const result = await new Client().call("/sign-in/email", { email, password: "wrong-password-value" });
    expect(result.status).toBe(401);
    const row = await db.auditLog.findFirstOrThrow({ where: { action: "auth.sign_in", outcome: "FAILURE", targetId: ownerId } });
    expect(row).toMatchObject({ actorType: "ANONYMOUS", actorId: null, targetId: ownerId });
  });
});

describe("MFA", () => {
  it("без MFA сесія є, але доступу OWNER немає", async () => {
    const client = new Client();
    const result = await client.call("/sign-in/email", { email, password });
    expect(result.status).toBe(200);
    expect(result.setCookie.join()).toMatch(/HttpOnly/i);
    expect(result.setCookie.join()).toMatch(/SameSite=Lax/i);
    expect(ownerAccess((await client.session()).user)).toBe("MFA_REQUIRED");

    actAs(client);
    await expect((await guards()).requireOwner()).rejects.toThrow("redirect:/setup-mfa");

    const enabled = await client.call("/two-factor/enable", { password });
    expect(enabled.status).toBe(200);
    uri = enabled.body.totpURI;
    backupCodes = enabled.body.backupCodes;
    expect((await client.call("/two-factor/verify-totp", { code: totp(uri) })).status).toBe(200);
    expect(ownerAccess((await client.session()).user)).toBe("OK");
    expect(await audit("auth.mfa_enabled")).toBe(1);
  });

  it("пароль без коду не дає сесії", async () => {
    const client = new Client();
    const result = await client.call("/sign-in/email", { email, password });
    expect(result.body.twoFactorRedirect).toBe(true);
    expect(await client.session()).toBeNull();
    expect(await audit("auth.password_accepted")).toBe(1);
  });

  it("trustDevice відхиляється", async () => {
    const client = new Client();
    await client.call("/sign-in/email", { email, password });
    const result = await client.call("/two-factor/verify-totp", { code: totp(uri), trustDevice: true });
    expect(result.status).toBe(400);
    expect(await client.session()).toBeNull();
  });

  it("TOTP-код одноразовий", async () => {
    await db.totpUse.deleteMany();
    const code = totp(uri);
    const first = new Client();
    await first.call("/sign-in/email", { email, password });
    expect((await first.call("/two-factor/verify-totp", { code })).status).toBe(200);

    const second = new Client();
    await second.call("/sign-in/email", { email, password });
    expect((await second.call("/two-factor/verify-totp", { code })).status).toBe(401);
    expect(await second.session()).toBeNull();
    const row = await db.auditLog.findFirst({ where: { metadata: { path: ["reason"], equals: "code_reused" } } });
    expect(row).not.toBeNull();
  });
});

describe("сесії", () => {
  it("без cookie та з підробленою cookie доступу немає", async () => {
    const { requireOwner } = await guards();
    actAs(null);
    await expect(requireOwner()).rejects.toThrow("redirect:/login");

    const real = await signedIn();
    const [name, value] = [...real.cookies].find(([k]) => k.endsWith("session_token"))!;
    const row = await db.session.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    // Токен з БД без підпису та з чужим підписом.
    for (const forged of [row.token, `${row.token}.AAAA`, value.slice(0, -6) + "AAAAAA"]) {
      const client = new Client();
      client.cookies.set(name, forged);
      actAs(client);
      await expect(requireOwner()).rejects.toThrow("redirect:/login");
    }
    actAs(real);
    await expect(requireOwner()).resolves.toBeTruthy();
  });

  it("прострочена сесія і logout відхиляються", async () => {
    const expired = await signedIn();
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await expired.session()).toBeNull();

    const client = await signedIn();
    const stolen = new Client();
    stolen.cookies = new Map(client.cookies);
    expect((await client.call("/sign-out")).status).toBe(200);
    expect(await stolen.session()).toBeNull();
    expect(await audit("auth.sign_out")).toBe(1);
  });

  it("DISABLED і не OWNER не проходять", async () => {
    const { requireOwner } = await guards();
    const client = await signedIn();
    actAs(client);
    await db.user.update({ where: { id: ownerId }, data: { role: "AUDITOR" } });
    await expect(requireOwner()).rejects.toThrow("forbidden");
    await db.user.update({ where: { id: ownerId }, data: { role: "OWNER", status: "DISABLED" } });
    await expect(requireOwner()).rejects.toThrow("forbidden");

    const blocked = new Client();
    await blocked.call("/sign-in/email", { email, password });
    await blocked.call("/two-factor/verify-backup-code", { code: backupCodes.pop() });
    expect(await blocked.session()).toBeNull();
    await db.user.update({ where: { id: ownerId }, data: { status: "ACTIVE" } });
  });
});

describe("зміни та audit", () => {
  it("Server Action без сесії або з чужим Origin нічого не змінює", async () => {
    const { updateProfile } = await actions();
    const form = new FormData();
    form.set("name", "Changed");

    actAs(null);
    await expect(updateProfile(form)).rejects.toThrow("redirect:/login");
    actAs(await signedIn(), "https://evil.example");
    await expect(updateProfile(form)).rejects.toThrow("forbidden");
    expect((await db.user.findUniqueOrThrow({ where: { id: ownerId } })).name).toBe("Owner");
    expect(await audit("user.profile_update")).toBe(0);
  });

  it("зміна профілю і відкликання сесій фіксуються", async () => {
    const { updateProfile, revokeOtherSessions } = await actions();
    const other = await signedIn();
    const current = await signedIn();
    actAs(current);

    const form = new FormData();
    form.set("name", "Changed");
    await updateProfile(form);
    expect(await audit("user.profile_update")).toBe(1);

    await revokeOtherSessions();
    expect(await other.session()).toBeNull();
    expect(await current.session()).not.toBeNull();
    expect(await audit("auth.sessions_revoke")).toBe(1);
  });

  it("зміна пароля відкликає інші сесії, навіть якщо клієнт просить не відкликати", async () => {
    const other = await signedIn();
    const current = await signedIn();
    const result = await current.call("/change-password", {
      currentPassword: password,
      newPassword: "another long passphrase here",
      revokeOtherSessions: false,
    });
    expect(result.status).toBe(200);
    expect(await other.session()).toBeNull();
    expect(await current.session()).not.toBeNull();
    expect(await audit("auth.password_change")).toBe(1);
  });

  it("audit не можна змінити, видалити чи очистити", async () => {
    await expect(db.auditLog.updateMany({ data: { action: "x" } })).rejects.toThrow(/append-only/);
    await expect(db.auditLog.deleteMany()).rejects.toThrow(/append-only/);
    await expect(db.$executeRawUnsafe('TRUNCATE "AuditLog"')).rejects.toThrow(/append-only/);
  });

  it("у журналі немає паролів, кодів і токенів", async () => {
    const dump = JSON.stringify(await db.auditLog.findMany());
    const secrets = [password, "wrong-password-value", "another long passphrase here", ...backupCodes];
    const tokens = (await db.session.findMany()).map((s) => s.token);
    for (const secret of [...secrets, ...tokens]) expect(dump).not.toContain(secret);
  });

  it("reset-mfa вимикає MFA, відкликає сесії та пишеться в audit", async () => {
    await resetMfa(email);
    expect(await db.session.count()).toBe(0);
    expect(await db.twoFactor.count()).toBe(0);
    expect(await audit("cli.mfa_reset")).toBe(1);
  });
});

describe("rate limit", () => {
  it("шоста спроба входу з одного IP за хвилину дає 429", async () => {
    const client = new Client();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await client.call("/sign-in/email", { email, password: "wrong-password-value" })).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await db.rateLimit.count()).toBeGreaterThan(0);
  });
});
