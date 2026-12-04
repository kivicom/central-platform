"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formResult, type FormState } from "@/lib/form-state";
import { confirm, reason } from "@/lib/forms";
import { currency, parseMoney } from "@/lib/money";
import { ownerMutation, requireOwner } from "@/modules/auth/guards";
import * as expenses from "@/modules/expenses/service";

const refresh = () => {
  for (const path of ["/expenses", "/dashboard"]) revalidatePath(path);
};

const creation = z.object({
  spentOn: z.iso.date("вкажіть дату витрати").transform((d) => new Date(`${d}T00:00:00Z`)),
  amount: z.string(),
  currency,
  category: z.enum(expenses.CATEGORIES, "оберіть категорію"),
  description: z.string().trim().min(1, "додайте опис").max(200),
  idempotencyKey: z.uuid(),
});

export async function createExpense(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(creation, Object.fromEntries(form), async ({ data: { amount, ...data }, tx }) => {
      const { id } = await expenses.createExpense(tx, { ...data, amountMinor: parseMoney(amount, data.currency) });
      return { action: "expense.create", targetType: "expense", targetId: id };
    });
    refresh();
  });
}

const voiding = z.object({ id: z.string(), reason, confirm });

export async function voidExpense(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(voiding, Object.fromEntries(form), async ({ data, tx }) => {
      await expenses.voidExpense(tx, data.id, data.reason);
      return { action: "expense.void", targetType: "expense", targetId: data.id, metadata: { reason: data.reason } };
    });
    refresh();
  });
}
