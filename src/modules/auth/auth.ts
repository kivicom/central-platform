import { createHmac } from "node:crypto";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import { db } from "../../lib/db";
import { env } from "../../lib/env";
import { IP_HEADER, requestMeta } from "../../lib/request";
import { recordAudit, type AuditEvent } from "../audit/record";
import type { AuditAction } from "../audit/actions";

export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const MIN_PASSWORD_LENGTH = 14;

/** TOTP приймається в межах ±1 кроку по 30 с, тобто код живе до 90 с. */
const TOTP_REPLAY_TTL_MS = 120_000;

const AUDITED_PATHS: Record<string, AuditAction> = {
  "/sign-in/email": "auth.sign_in",
  "/two-factor/verify-totp": "auth.mfa_verify",
  "/two-factor/verify-backup-code": "auth.backup_code_verify",
  "/two-factor/enable": "auth.mfa_setup_start",
  "/sign-out": "auth.sign_out",
  "/change-password": "auth.password_change",
};

type Ctx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** Користувач із сесії або з незавершеного 2FA-виклику. */
async function currentUserId(ctx: Ctx): Promise<{ userId: string; hasSession: boolean } | null> {
  const session = await getSessionFromCtx(ctx);
  if (session) return { userId: session.user.id, hasSession: true };
  const cookie = ctx.context.createAuthCookie("two_factor");
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!identifier) return null;
  const pending = await ctx.context.internalAdapter.findVerificationValue(identifier);
  return pending ? { userId: pending.value, hasSession: false } : null;
}

/** Атомарно «займає» код. Повторне використання відхиляється первинним ключем. */
async function claimTotpCode(userId: string, code: string): Promise<boolean> {
  const codeHash = createHmac("sha256", env.BETTER_AUTH_SECRET).update(`${userId}:${code}`).digest("hex");
  await db.totpUse.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  const { count } = await db.totpUse.createMany({
    data: [{ userId, codeHash, expiresAt: new Date(Date.now() + TOTP_REPLAY_TTL_MS) }],
    skipDuplicates: true,
  });
  return count === 1;
}

const beforeHook = createAuthMiddleware(async (ctx) => {
  const body = (ctx.body ?? {}) as Record<string, unknown>;

  // «Довірений пристрій» обходив би MFA на 30 днів.
  if (body.trustDevice) throw new APIError("BAD_REQUEST", { message: "trustDevice вимкнений" });

  const identity =
    ctx.path === "/two-factor/verify-totp" || ctx.path === "/sign-out" ? await currentUserId(ctx) : null;

  if (ctx.path === "/two-factor/verify-totp" && identity && typeof body.code === "string") {
    if (!(await claimTotpCode(identity.userId, body.code))) {
      await recordAudit({
        action: "auth.mfa_verify",
        actorType: "ANONYMOUS",
        targetType: "user",
        targetId: identity.userId,
        outcome: "FAILURE",
        metadata: { reason: "code_reused" },
        ...requestMeta(ctx.headers),
      });
      throw new APIError("UNAUTHORIZED", { message: "Код уже використаний, дочекайся наступного" });
    }
  }

  // Після sign-out сесії вже нема, тому записуємо актора заздалегідь.
  if (ctx.path === "/sign-out" && identity) {
    await recordAudit({
      action: "auth.sign_out",
      actorType: "USER",
      actorId: identity.userId,
      targetType: "user",
      targetId: identity.userId,
      ...requestMeta(ctx.headers),
    });
  }

  // Зміна пароля завжди відкликає інші сесії, незалежно від бажання клієнта.
  if (ctx.path === "/change-password") {
    return { context: { body: { ...body, revokeOtherSessions: true } } };
  }
});

const afterHook = createAuthMiddleware(async (ctx) => {
  let action = AUDITED_PATHS[ctx.path];
  if (!action || ctx.path === "/sign-out") return;

  const returned = ctx.context.returned;
  const failed = returned instanceof APIError;
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const newSession = ctx.context.newSession;

  let userId: string | null = newSession?.user.id ?? null;
  if (ctx.path === "/sign-in/email" && typeof body.email === "string") {
    const user = await db.user.findUnique({
      where: { email: body.email.toLowerCase() },
      select: { id: true, twoFactorEnabled: true },
    });
    userId = user?.id ?? null;
    // З увімкненою MFA пароль — лише перший крок, сесії ще нема.
    if (!failed && user?.twoFactorEnabled) action = "auth.password_accepted";
  }
  userId ??= (await currentUserId(ctx))?.userId ?? null;

  // Authenticated = пройшов перевірку. Невдалі спроби входу не приписуємо власнику акаунта.
  const anonymous = failed && (ctx.path === "/sign-in/email" || ctx.path.startsWith("/two-factor/verify"));
  const event: AuditEvent = {
    action,
    actorType: anonymous || !userId ? "ANONYMOUS" : "USER",
    actorId: anonymous ? null : userId,
    targetType: userId ? "user" : null,
    targetId: userId,
    outcome: failed ? "FAILURE" : "SUCCESS",
    metadata: failed && typeof returned.body?.code === "string" ? { errorCode: returned.body.code } : undefined,
    ...requestMeta(ctx.headers),
  };
  await recordAudit(event);
});

export const auth = betterAuth({
  appName: "Central Platform",
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: prismaAdapter(db, { provider: "postgresql" }),
  telemetry: { enabled: false },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: MIN_PASSWORD_LENGTH,
  },
  user: {
    additionalFields: {
      role: { type: "string", required: false, input: false },
      status: { type: "string", required: false, input: false },
    },
  },
  session: {
    expiresIn: SESSION_TTL_SECONDS,
    disableSessionRefresh: true,
    // З cookieCache був обхід 2FA (GHSA-xg6x-h9c9-2m83).
    cookieCache: { enabled: false },
  },
  rateLimit: {
    enabled: true,
    storage: "database",
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/two-factor/*": { window: 60, max: 5 },
      "/change-password": { window: 60, max: 3 },
    },
  },
  advanced: {
    useSecureCookies: env.BETTER_AUTH_URL.startsWith("https:"),
    defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
    ipAddress: { ipAddressHeaders: [IP_HEADER] },
    disableCSRFCheck: false,
    disableOriginCheck: false,
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          const user = await db.user.findUnique({ where: { id: session.userId }, select: { status: true } });
          if (user?.status !== "ACTIVE") return false;
        },
      },
    },
    user: {
      update: {
        after: async (user) => {
          // Єдиний шлях, яким бібліотека вмикає MFA, — перше успішне підтвердження TOTP.
          if ((user as { twoFactorEnabled?: boolean }).twoFactorEnabled) {
            await recordAudit({
              action: "auth.mfa_enabled",
              actorType: "USER",
              actorId: user.id,
              targetType: "user",
              targetId: user.id,
            });
          }
        },
      },
    },
  },
  hooks: { before: beforeHook, after: afterHook },
  plugins: [twoFactor({ issuer: "Central Platform" })],
});
