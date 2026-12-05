import { db, type Tx } from "../../lib/db";
import type { AuditAction } from "./actions";

/**
 * Дозволені поля metadata. Все інше відкидається, щоб паролі, токени
 * та коди не потрапили в журнал випадково.
 */
const METADATA_KEYS = ["changedFields", "reason", "revokedCount", "errorCode", "version", "revision", "mode", "graceHours", "hostname", "invoice", "step"] as const;

type Metadata = Partial<Record<(typeof METADATA_KEYS)[number], string | number | string[]>>;

export type AuditEvent = {
  action: AuditAction;
  actorType: "USER" | "SYSTEM" | "ANONYMOUS";
  actorId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  outcome?: "SUCCESS" | "FAILURE";
  requestId?: string | null;
  ip?: string | null;
  metadata?: Metadata;
};

export function safeMetadata(input: Record<string, unknown> | undefined): Metadata | undefined {
  if (!input) return undefined;
  const entries = METADATA_KEYS.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]);
  return entries.length ? (Object.fromEntries(entries) as Metadata) : undefined;
}

/** Для бізнес-змін передавай tx, щоб запис і зміна були атомарними. */
export async function recordAudit(event: AuditEvent, client: Tx = db): Promise<void> {
  const { metadata, outcome = "SUCCESS", ...rest } = event;
  await client.auditLog.create({ data: { ...rest, outcome, metadata: safeMetadata(metadata) } });
}
