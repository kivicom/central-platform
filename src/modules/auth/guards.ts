import { headers } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import type { z } from "zod";
import { db, type Tx } from "../../lib/db";
import { isSameOrigin, requestMeta } from "../../lib/request";
import { recordAudit, type AuditEvent } from "../audit/record";
import { ownerAccess } from "./access";
import { auth } from "./auth";

async function currentSession() {
  return auth.api.getSession({ headers: await headers() });
}

/** Викликати в КОЖНІЙ захищеній page, Server Action і route handler. */
export async function requireOwner() {
  const session = await currentSession();
  const access = ownerAccess(session?.user);
  if (access === "ANONYMOUS") redirect("/login");
  if (access === "MFA_REQUIRED") redirect("/setup-mfa");
  if (access === "FORBIDDEN") forbidden();
  return session!;
}

/** Лише для сторінки налаштування MFA: сесія є, другий фактор ще не увімкнений. */
export async function requireMfaSetup() {
  const session = await currentSession();
  const access = ownerAccess(session?.user);
  if (access === "ANONYMOUS") redirect("/login");
  if (access === "OK") redirect("/dashboard");
  if (access === "FORBIDDEN") forbidden();
  return session!;
}

type Audited = Pick<AuditEvent, "action" | "targetType" | "targetId" | "metadata">;

/**
 * Обгортка для змін: права, Origin, валідація, а зміна й audit — в одній транзакції.
 */
export async function ownerMutation<S extends z.ZodType>(
  schema: S,
  input: unknown,
  mutate: (args: {
    data: z.output<S>;
    tx: Tx;
    userId: string;
    sessionId: string;
  }) => Promise<Audited>,
): Promise<void> {
  const session = await requireOwner();
  const requestHeaders = await headers();
  if (!isSameOrigin(requestHeaders)) forbidden();
  const data = schema.parse(input);

  await db.$transaction(async (tx) => {
    const audited = await mutate({ data, tx, userId: session.user.id, sessionId: session.session.id });
    await recordAudit(
      { ...audited, actorType: "USER", actorId: session.user.id, ...requestMeta(requestHeaders) },
      tx,
    );
  });
}
