"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { UserError } from "@/lib/errors";
import { formResult, type FormState } from "@/lib/form-state";
import { confirm, reason, recordStatus } from "@/lib/forms";
import { currency, parseMoney } from "@/lib/money";
import { ownerMutation, requireOwner } from "@/modules/auth/guards";
import { scopeFromForm } from "@/modules/catalog/feature-set";
import type { Manifest } from "@/modules/catalog/manifest";
import * as plans from "@/modules/plans/service";

const refresh = () => revalidatePath("/plans", "layout");
const target = (id: string) => ({ targetType: "plan", targetId: id });
const revision = z.coerce.number().int().min(0);

const creation = z.object({
  productId: z.string().min(1, "оберіть продукт"),
  name: z.string().trim().min(1, "обов'язкова назва").max(100),
});

export async function createPlan(form: FormData): Promise<FormState> {
  await requireOwner();
  let id = "";
  const result = await formResult(async () => {
    await ownerMutation(creation, Object.fromEntries(form), async ({ data, tx }) => {
      id = (await plans.createPlan(tx, data)).id;
      return { action: "plan.create", ...target(id) };
    });
  });
  if (result.errors) return result;
  refresh();
  redirect(`/plans/${id}/draft`);
}

const draft = z.object({
  id: z.string(),
  revision,
  productVersionId: z.string(),
  currency,
  monthly: z.string(),
  setup: z.string(),
});

export async function saveDraft(form: FormData): Promise<FormState> {
  await requireOwner();
  const fields = Object.fromEntries(form);
  return formResult(async () => {
    await ownerMutation(draft, fields, async ({ data, tx }) => {
      const version = await tx.productVersion.findUnique({ where: { id: data.productVersionId } });
      if (!version) throw new UserError("версію manifest не знайдено");
      await plans.saveDraft(tx, data.id, data.revision, {
        productVersionId: version.id,
        currency: data.currency,
        monthlyMinor: parseMoney(data.monthly, data.currency),
        setupMinor: parseMoney(data.setup, data.currency),
        features: scopeFromForm(version.manifest as Manifest, fields),
      });
      return { action: "plan.draft_save", ...target(data.id) };
    });
    refresh();
  });
}

const discard = z.object({ id: z.string() });

export async function discardDraft(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(discard, Object.fromEntries(form), async ({ data, tx }) => {
      await plans.discardDraft(tx, data.id);
      return { action: "plan.draft_discard", ...target(data.id) };
    });
    refresh();
  });
}

const publication = z.object({ id: z.string(), revision, reason, confirm });

export async function publishPlan(form: FormData): Promise<FormState> {
  await requireOwner();
  let path = "";
  const result = await formResult(async () => {
    await ownerMutation(publication, Object.fromEntries(form), async ({ data, tx, userId }) => {
      const { version } = await plans.publishPlan(tx, data.id, { ...data, userId });
      path = `/plans/${data.id}/versions/${version}`;
      return { action: "plan.publish", ...target(data.id), metadata: { version, reason: data.reason } };
    });
  });
  if (result.errors) return result;
  refresh();
  redirect(path);
}

const statusChange = z.object({ id: z.string(), status: recordStatus, reason, confirm });

export async function setPlanStatus(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(statusChange, Object.fromEntries(form), async ({ data, tx }) => {
      await plans.setPlanStatus(tx, data.id, data.status);
      return {
        action: data.status === "ARCHIVED" ? "plan.archive" : "plan.restore",
        ...target(data.id),
        metadata: { reason: data.reason },
      };
    });
    refresh();
  });
}
