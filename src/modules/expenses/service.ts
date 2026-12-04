import type { ExpenseCategory } from "../../generated/prisma/client";
import type { Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";

export const CATEGORIES = ["HOSTING", "DOMAIN", "SOFTWARE", "MARKETING", "SERVICES", "FEES", "TAX", "OTHER"] as const satisfies ExpenseCategory[];

type Input = {
  spentOn: Date;
  amountMinor: number;
  currency: string;
  category: ExpenseCategory;
  description: string;
  idempotencyKey: string;
};

export async function createExpense(tx: Tx, input: Input, now = new Date()) {
  if (input.amountMinor <= 0) throw new UserError("сума має бути більшою за нуль");
  if (input.spentOn > now) throw new UserError("дата витрати в майбутньому");
  // Паралельний повтор зупинить унікальний індекс.
  if (await tx.expense.findUnique({ where: { idempotencyKey: input.idempotencyKey } })) {
    throw new UserError("цю витрату вже внесено");
  }
  return tx.expense.create({ data: input });
}

/** Помилковий запис не редагується: анулюється й вноситься заново. */
export async function voidExpense(tx: Tx, id: string, reason: string, now = new Date()) {
  const { count } = await tx.expense.updateMany({ where: { id, voidedAt: null }, data: { voidedAt: now, voidReason: reason } });
  if (!count) throw new UserError("витрату не знайдено або вже анульовано");
}
