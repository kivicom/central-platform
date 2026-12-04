import { z } from "zod";
import { currency } from "../../lib/money";

function isTimeZone(value: string): boolean {
  // Лише назви IANA, не зсуви на кшталт +02:00.
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Порожнє поле форми = null. */
const optional = (schema: z.ZodString) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() ? v.trim() : null), schema.nullable());

export const customerFields = z.object({
  businessName: z.string().trim().min(1, "обов'язкова назва").max(200),
  contactName: optional(z.string().max(100)),
  email: optional(z.string().max(200).regex(z.regexes.email, "некоректний email")),
  phone: optional(z.string().regex(/^\+?[0-9 ()-]{5,30}$/, "лише цифри, пробіли, ()-")),
  telegram: optional(z.string().regex(/^@?[A-Za-z0-9_]{5,32}$/, "очікується username")),
  billingCurrency: currency,
  timezone: z.string().trim().max(64).refine(isTimeZone, "невідома IANA timezone"),
});
