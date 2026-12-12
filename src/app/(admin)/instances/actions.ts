"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formResult, type FormState } from "@/lib/form-state";
import { confirm, reason, recordStatus } from "@/lib/forms";
import { ownerMutation, requireOwner } from "@/modules/auth/guards";
import type { Manifest } from "@/modules/catalog/manifest";
import { GRACE_HOURS, issueCredential as issue, revokeCredential as revoke } from "@/modules/instances/credentials";
import { scopeFromForm } from "@/modules/instances/license";
import * as instances from "@/modules/instances/service";
import * as deployments from "@/modules/deployments/service";
import { STEPS } from "@/modules/deployments/steps";

const refresh = () => revalidatePath("/instances", "layout");
const target = (id: string) => ({ targetType: "instance", targetId: id });

const creation = z.object({
  customerId: z.string(),
  productId: z.string().min(1, "оберіть продукт"),
  name: z.string().trim().min(1, "обов'язкова назва").max(100),
});

export async function createInstance(form: FormData): Promise<FormState> {
  await requireOwner();
  let id = "";
  const result = await formResult(async () => {
    await ownerMutation(creation, Object.fromEntries(form), async ({ data, tx }) => {
      const created = await instances.createInstance(tx, data);
      id = created.id;
      return { action: "instance.create", ...target(id), metadata: { version: created.version } };
    });
  });
  if (result.errors) return result;
  revalidatePath("/customers", "layout");
  redirect(`/instances/${id}`);
}

const config = z.object({ id: z.string(), productVersionId: z.string(), source: z.string() });

export async function updateConfig(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(config, Object.fromEntries(form), async ({ data, tx }) => {
      const metadata = await instances.updateConfig(tx, data.id, data);
      return { action: "instance.config_update", ...target(data.id), metadata };
    });
    refresh();
  });
}

const license = z.looseObject({ id: z.string(), mode: z.enum(["SUBSCRIPTION", "PERPETUAL"]), reason, confirm });

export async function setLicense(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(license, Object.fromEntries(form), async ({ data, tx }) => {
      const { productVersion } = await instances.lockInstance(tx, data.id);
      const scope = scopeFromForm(productVersion.manifest as Manifest, data);
      await instances.setLicense(tx, data.id, data.mode, scope);
      return { action: "license.set", ...target(data.id), metadata: { mode: data.mode, reason: data.reason } };
    });
    refresh();
  });
}

const issuance = z.object({
  id: z.string(),
  graceHours: z.coerce.number().refine((h) => (GRACE_HOURS as readonly number[]).includes(h), "недопустимий період"),
  reason,
  confirm,
});

/** Секрет повертається лише тут, один раз. Не писати його в audit, URL чи логи. */
export async function issueCredential(form: FormData): Promise<FormState> {
  await requireOwner();
  let secret = "";
  return formResult(async () => {
    await ownerMutation(issuance, Object.fromEntries(form), async ({ data, tx }) => {
      await instances.lockInstance(tx, data.id);
      const { token, rotated } = await issue(tx, data.id, data.graceHours);
      secret = token;
      return {
        action: rotated ? "credential.rotate" : "credential.issue",
        ...target(data.id),
        metadata: { reason: data.reason, ...(rotated && { graceHours: data.graceHours }) },
      };
    });
    refresh();
    return { secret };
  });
}

const revocation = z.object({ id: z.string(), credentialId: z.string(), reason, confirm });

export async function revokeCredential(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(revocation, Object.fromEntries(form), async ({ data, tx }) => {
      await instances.lockInstance(tx, data.id);
      await revoke(tx, data.id, data.credentialId);
      return { action: "credential.revoke", ...target(data.id), metadata: { reason: data.reason } };
    });
    refresh();
  });
}

const statusChange = z.object({ id: z.string(), status: recordStatus, reason, confirm });

export async function setInstanceStatus(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(statusChange, Object.fromEntries(form), async ({ data, tx }) => {
      await instances.setInstanceStatus(tx, data.id, data.status);
      return {
        action: data.status === "ARCHIVED" ? "instance.archive" : "instance.restore",
        ...target(data.id),
        metadata: { reason: data.reason },
      };
    });
    refresh();
  });
}

const domain = z.object({ id: z.string(), hostname: z.string().max(300), component: z.string().max(32).optional() });

export async function addDomain(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(domain, Object.fromEntries(form), async ({ data, tx }) => {
      const { hostname } = await instances.addDomain(tx, data.id, data.hostname, data.component);
      return { action: "domain.add", ...target(data.id), metadata: { hostname } };
    });
    refresh();
  });
}

const removal = z.object({ id: z.string(), domainId: z.string() });

export async function removeDomain(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(removal, Object.fromEntries(form), async ({ data, tx }) => {
      const { hostname } = await instances.removeDomain(tx, data.id, data.domainId);
      return { action: "domain.remove", ...target(data.id), metadata: { hostname } };
    });
    refresh();
  });
}

const assignment = z.object({ id: z.string(), serverId: z.string().min(1, "оберіть сервер") });

export async function assignServer(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(assignment, Object.fromEntries(form), async ({ data, tx }) => {
      await deployments.assignServer(tx, data.id, data.serverId);
      return { action: "instance.server_set", ...target(data.id) };
    });
    refresh();
  });
}

const start = z.object({ id: z.string() });

export async function startDeployment(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(start, Object.fromEntries(form), async ({ data, tx }) => {
      await deployments.startDeployment(tx, data.id);
      return { action: "deployment.start", ...target(data.id) };
    });
    refresh();
  });
}

const report = z.object({
  id: z.string(),
  deploymentId: z.string(),
  step: z.enum(STEPS),
  result: z.enum(["ok", "failed"]),
  note: z.string().trim().max(200).optional(),
});

export async function reportStep(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(report, Object.fromEntries(form), async ({ data, tx }) => {
      const ok = data.result === "ok";
      await deployments.reportStep(tx, data.id, { id: data.deploymentId, step: data.step, ok, note: data.note });
      return { action: "deployment.step", ...target(data.id), metadata: { step: data.step, mode: data.result } };
    });
    refresh();
  });
}

const rollback = z.object({ id: z.string(), deploymentId: z.string(), reason, confirm });

export async function rollbackDeployment(form: FormData): Promise<FormState> {
  await requireOwner();
  return formResult(async () => {
    await ownerMutation(rollback, Object.fromEntries(form), async ({ data, tx }) => {
      await deployments.rollbackDeployment(tx, data.id, data.deploymentId, data.reason);
      return { action: "deployment.rollback", ...target(data.id), metadata: { reason: data.reason } };
    });
    refresh();
  });
}

const upgrade = z.object({
  id: z.string(),
  productVersionId: z.string().min(1, "оберіть версію"),
  // Порожньо: конфігурація лишається чинною. Перевіряє її service.
  source: z.string().optional(),
  allowDowngrade: z.preprocess((v) => v === "on", z.boolean()),
  reason,
  confirm,
});

export async function upgradeInstance(form: FormData): Promise<FormState> {
  await requireOwner();
  let next = "";
  const result = await formResult(async () => {
    await ownerMutation(upgrade, Object.fromEntries(form), async ({ data, tx }) => {
      const result = await deployments.upgradeInstance(tx, data.id, data);
      next = `/instances/${data.id}/upgrade?to=${data.productVersionId}`;
      return {
        action: result.downgrade ? "deployment.downgrade" : "deployment.upgrade",
        ...target(data.id),
        metadata: { from: result.from, to: result.to, revision: result.revision, reason: data.reason },
      };
    });
    refresh();
  });
  if (result.errors) return result;
  redirect(next);
}
