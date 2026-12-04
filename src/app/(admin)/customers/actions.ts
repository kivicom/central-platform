"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formResult, type FormState } from "@/lib/form-state";
import { confirm, reason, recordStatus } from "@/lib/forms";
import { ownerMutation, requireOwner } from "@/modules/auth/guards";
import { customerFields } from "@/modules/customers/schema";
import * as customers from "@/modules/customers/service";

export async function createCustomer(form: FormData): Promise<FormState> {
  await requireOwner();
  let id = "";
  const result = await formResult(async () => {
    await ownerMutation(customerFields, Object.fromEntries(form), async ({ data, tx }) => {
      ({ id } = await tx.customer.create({ data }));
      return { action: "customer.create", targetType: "customer", targetId: id };
    });
  });
  if (result.errors) return result;
  revalidatePath("/customers");
  redirect(`/customers/${id}`);
}

const update = customerFields.extend({ id: z.string() });

export async function updateCustomer(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(update, Object.fromEntries(form), async ({ data: { id, ...fields }, tx }) => {
      const changedFields = await customers.updateCustomer(tx, id, fields);
      // Лише назви полів: значення контактів у журнал не пишуться.
      return { action: "customer.update", targetType: "customer", targetId: id, metadata: { changedFields } };
    });
    revalidatePath("/customers", "layout");
  });
}

const statusChange = z.object({ id: z.string(), status: recordStatus, reason, confirm });

export async function setCustomerStatus(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(statusChange, Object.fromEntries(form), async ({ data, tx }) => {
      await customers.setCustomerStatus(tx, data.id, data.status);
      return {
        action: data.status === "ARCHIVED" ? "customer.archive" : "customer.restore",
        targetType: "customer",
        targetId: data.id,
        metadata: { reason: data.reason },
      };
    });
    revalidatePath("/customers", "layout");
  });
}
