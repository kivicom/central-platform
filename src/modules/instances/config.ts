import { Ajv2020 } from "ajv/dist/2020.js";
import { UserError } from "../../lib/errors";

export const MAX_CONFIG_BYTES = 32 * 1024;

export function parseConfig(source: string): Record<string, unknown> {
  if (Buffer.byteLength(source) > MAX_CONFIG_BYTES) throw new UserError("конфігурація більша за 32 KiB");
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new UserError("конфігурація: це не коректний JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new UserError("конфігурація має бути JSON-об'єктом");
  }
  // PostgreSQL jsonb не зберігає U+0000.
  if (JSON.stringify(value).includes("\\u0000")) throw new UserError("конфігурація містить символ U+0000");
  return value as Record<string, unknown>;
}

/** Схема вже пройшла allowlist при публікації manifest. Тексти помилок не містять значень. */
export function checkConfig(schema: Record<string, unknown>, config: unknown) {
  const validate = new Ajv2020({ strict: true }).compile(schema);
  if (validate(config)) return;
  const problems = validate.errors!.map((e) => `${e.instancePath || "/"} ${e.message}`).join("; ");
  throw new UserError(`конфігурація не відповідає схемі: ${problems}`);
}
