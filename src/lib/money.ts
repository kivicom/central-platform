import { z } from "zod";
import { UserError } from "./errors";

const currencies = new Set(Intl.supportedValuesOf("currency"));
export const currency = z.string().trim().toUpperCase().refine((c) => currencies.has(c), "невідомий код ISO 4217");

const MAX_MINOR = 2_147_483_647;

const digits = (code: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits!;

/** "25.50" → 2550. Без float: рядок ділиться на цілу та дробову частини. */
export function parseMoney(input: string, code: string): number {
  const match = /^(\d{1,10})(?:[.,](\d+))?$/.exec(input.trim());
  if (!match) throw new UserError(`некоректна сума: «${input}»`);
  const [, whole, fraction = ""] = match;
  const scale = digits(code);
  if (fraction.length > scale) throw new UserError(`${code}: не більше ${scale} знаків після крапки`);
  const minor = Number(whole + fraction.padEnd(scale, "0"));
  if (minor > MAX_MINOR) throw new UserError("сума завелика");
  return minor;
}

/** 2550 → "25.50", для полів форми й таблиць. */
export function formatMoney(minor: number, code: string): string {
  const scale = digits(code);
  if (!scale) return String(minor);
  // Знак окремо: від'ємним буває грошовий результат.
  const sign = minor < 0 ? "-" : "";
  const text = String(Math.abs(minor)).padStart(scale + 1, "0");
  return `${sign}${text.slice(0, -scale)}.${text.slice(-scale)}`;
}
