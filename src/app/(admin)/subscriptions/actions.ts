"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formResult, type FormState } from "@/lib/form-state";
import { confirm, reason } from "@/lib/forms";
import { parseMoney } from "@/lib/money";
import { ownerMutation, requireOwner } from "@/modules/auth/guards";
import * as billing from "@/modules/subscriptions/billing";
import * as subscriptions from "@/modules/subscriptions/service";

const refresh = () => {
  for (const path of ["/subscriptions", "/invoices", "/payments"]) revalidatePath(path, "layout");
};
// Усі дії з рахунками та оплатами пишуться на підписку: історія в одному місці.
const target = (id: string) => ({ targetType: "subscription", targetId: id });
const days = (max: number) => z.string().regex(/^\d{1,3}$/, "ціле число").transform(Number).pipe(z.number().max(max));

const creation = z.object({
  instanceId: z.string(),
  planVersionId: z.string().min(1, "оберіть тариф"),
  trialDays: days(90),
  graceDays: days(60),
  reason,
  confirm,
});

export async function createSubscription(form: FormData): Promise<FormState> {
  await requireOwner();
  let id = "";
  const result = await formResult(async () => {
    await ownerMutation(creation, Object.fromEntries(form), async ({ data, tx }) => {
      id = (await subscriptions.createSubscription(tx, data)).id;
      return { action: "subscription.create", ...target(id), metadata: { reason: data.reason } };
    });
  });
  if (result.errors) return result;
  refresh();
  redirect(`/subscriptions/${id}`);
}

const planChange = z.object({ id: z.string(), planVersionId: z.string().min(1, "оберіть тариф"), reason, confirm });

export async function changePlan(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(planChange, Object.fromEntries(form), async ({ data, tx }) => {
      const { version } = await subscriptions.changePlan(tx, data.id, data.planVersionId);
      return { action: "subscription.plan_change", ...target(data.id), metadata: { version, reason: data.reason } };
    });
    refresh();
  });
}

const confirmed = z.object({ id: z.string(), reason, confirm });
const lifecycle = z.object({ id: z.string(), kind: z.enum(["schedule", "resume", "end"]), reason, confirm });
const LIFECYCLE = {
  schedule: [subscriptions.cancelAtPeriodEnd, "subscription.cancel_schedule"],
  resume: [subscriptions.resume, "subscription.cancel_resume"],
  end: [subscriptions.endNow, "subscription.end"],
} as const;

export async function changeLifecycle(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(lifecycle, Object.fromEntries(form), async ({ data, tx }) => {
      const [run, action] = LIFECYCLE[data.kind];
      await run(tx, data.id);
      return { action, ...target(data.id), metadata: { reason: data.reason } };
    });
    refresh();
  });
}

const invoice = confirmed.extend({
  months: z.coerce.number().int().min(1).max(12),
  includeSetup: z.literal("on").optional(),
});

export async function issueInvoice(form: FormData): Promise<FormState> {
  await requireOwner();
  let invoiceId = "";
  const result = await formResult(async () => {
    await ownerMutation(invoice, Object.fromEntries(form), async ({ data, tx }) => {
      const created = await billing.issueInvoice(tx, data.id, {
        months: data.months,
        includeSetup: data.includeSetup === "on",
      });
      invoiceId = created.id;
      return { action: "invoice.issue", ...target(data.id), metadata: { invoice: created.number, reason: data.reason } };
    });
  });
  if (result.errors) return result;
  refresh();
  redirect(`/invoices/${invoiceId}`);
}

export async function voidInvoice(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(confirmed, Object.fromEntries(form), async ({ data, tx }) => {
      const found = await billing.voidInvoice(tx, data.id);
      return {
        action: "invoice.void",
        ...target(found.subscriptionId),
        metadata: { invoice: found.number, reason: data.reason },
      };
    });
    refresh();
  });
}

const payment = confirmed.extend({
  amount: z.string(),
  reference: z.string().trim().min(3, "від 3 символів").max(100),
  idempotencyKey: z.uuid(),
  paidAt: z.iso.date("вкажіть дату оплати").transform((d) => new Date(`${d}T00:00:00Z`)),
});

export async function registerPayment(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(payment, Object.fromEntries(form), async ({ data, tx }) => {
      const found = await tx.invoice.findUnique({ where: { id: data.id } });
      const result = await billing.registerPayment(tx, data.id, {
        ...data,
        amountMinor: found ? parseMoney(data.amount, found.currency) : 0,
      });
      return {
        action: "payment.register",
        ...target(result.subscriptionId),
        metadata: { invoice: result.number, reason: data.reason },
      };
    });
    refresh();
  });
}

export async function reversePayment(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(confirmed, Object.fromEntries(form), async ({ data, tx }) => {
      const result = await billing.reversePayment(tx, data.id, data.reason);
      return {
        action: "payment.reverse",
        ...target(result.subscriptionId),
        metadata: { invoice: result.number, reason: data.reason },
      };
    });
    refresh();
  });
}
