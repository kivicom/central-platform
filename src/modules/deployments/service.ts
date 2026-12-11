import type { Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";
import { compareVersions, type Manifest } from "../catalog/manifest";
import { checkConfig, parseConfig } from "../instances/config";
import { lockInstance, updateConfig } from "../instances/service";
import { assertCapacity } from "../servers/service";
import { STEPS, type Step } from "./steps";

/** Не відкочене розгортання: його ресурси лишаються на сервері. */
export function liveDeployment(tx: Tx, instanceId: string) {
  return tx.deployment.findFirst({ where: { instanceId, status: { not: "ROLLED_BACK" } } });
}

export async function assignServer(tx: Tx, instanceId: string, serverId: string) {
  const instance = await lockInstance(tx, instanceId);
  if (instance.serverId === serverId) throw new UserError("instance уже на цьому сервері");
  if (await liveDeployment(tx, instanceId)) throw new UserError("спершу відкотіть розгортання");
  await tx.instance.update({ where: { id: instanceId }, data: { serverId } });
  await assertCapacity(tx, serverId);
}

/** Не створює й не активує підписку: це окрема дія власника після успішного smoke. */
export async function startDeployment(tx: Tx, instanceId: string) {
  const instance = await lockInstance(tx, instanceId);
  const manifest = instance.productVersion.manifest as Manifest;
  if (manifest.manifestFormat !== 2) throw new UserError("версію manifest формату 1 розгорнути не можна");
  if (!instance.serverId) throw new UserError("спершу призначте сервер");
  if (await liveDeployment(tx, instanceId)) throw new UserError("розгортання вже є");
  checkConfig(manifest.publicConfigSchema, instance.publicConfig ?? {});
  const domains = await tx.domain.findMany({ where: { instanceId } });
  const missing = manifest.components.filter((c) => c.domain && !domains.some((d) => d.component === c.name));
  if (missing.length) throw new UserError(`додайте домен для: ${missing.map((c) => c.name).join(", ")}`);
  await assertCapacity(tx, instance.serverId);
  return tx.deployment.create({
    data: {
      instanceId,
      serverId: instance.serverId,
      productVersionId: instance.productVersionId,
      configRevision: instance.configRevision,
    },
  });
}

async function lockDeployment(tx: Tx, instanceId: string, id: string) {
  await lockInstance(tx, instanceId);
  const deployment = await tx.deployment.findFirst({ where: { id, instanceId } });
  if (!deployment || deployment.status === "ROLLED_BACK") throw new UserError("розгортання не знайдено або його відкочено");
  return deployment;
}

type Report = { id: string; step: Step; ok: boolean; note?: string };

/** Відмітка лише наступного кроку: повторний чи застарілий запит нічого не змінює. */
export async function reportStep(tx: Tx, instanceId: string, { id, step, ok, note }: Report) {
  const deployment = await lockDeployment(tx, instanceId, id);
  if (STEPS[deployment.completedSteps] !== step) throw new UserError("цей крок зараз не очікується, оновіть сторінку");
  if (!ok && !note) throw new UserError("опишіть, що пішло не так");
  const completedSteps = deployment.completedSteps + (ok ? 1 : 0);
  const status = !ok ? "FAILED" : completedSteps === STEPS.length ? "SUCCEEDED" : "IN_PROGRESS";
  await tx.deployment.update({ where: { id }, data: { completedSteps, status } });
  await tx.deploymentEvent.create({ data: { deploymentId: id, step, ok, note: note || null } });
  return status;
}

/** Лише відмітка в обліку: runtime на сервері зупиняє власник, дані не видаляються. */
export async function rollbackDeployment(tx: Tx, instanceId: string, id: string, reason: string) {
  await lockDeployment(tx, instanceId, id);
  await tx.deployment.update({ where: { id }, data: { status: "ROLLED_BACK" } });
  await tx.deploymentEvent.create({ data: { deploymentId: id, step: "rollback", ok: true, note: reason } });
}

/**
 * Облік оновлення розгорнутого instance до іншої версії manifest (BT-17).
 * Central лише готує bundle і веде облік: команди на сервері виконує оператор.
 * Відкат на старішу версію — та сама операція з явним підтвердженням downgrade.
 */
export async function upgradeInstance(
  tx: Tx,
  instanceId: string,
  input: { productVersionId: string; reason: string; allowDowngrade: boolean; source?: string },
) {
  const instance = await lockInstance(tx, instanceId);
  const live = await liveDeployment(tx, instanceId);
  if (!live) throw new UserError("розгортання немає: версію instance змінюють звичайним редагуванням");
  if (live.status !== "SUCCEEDED") throw new UserError("оновлювати можна лише успішне розгортання: завершіть або відкотіть його");
  if (input.productVersionId === instance.productVersionId) throw new UserError("instance уже на цій версії");

  const target = await tx.productVersion.findFirst({ where: { id: input.productVersionId, productId: instance.productId } });
  if (!target) throw new UserError("версія не належить продукту");
  const targetManifest = target.manifest as Manifest;
  if (targetManifest.manifestFormat !== 2) throw new UserError("версію manifest формату 1 розгорнути не можна");

  const from = instance.productVersion.version;
  const downgrade = compareVersions(target.version, from) < 0;
  if (downgrade && !input.allowDowngrade) {
    throw new UserError(`${target.version} старіша за поточну ${from}: підтвердіть відкат версії`);
  }

  const domains = await tx.domain.findMany({ where: { instanceId } });
  const missing = targetManifest.components.filter((c) => c.domain && !domains.some((d) => d.component === c.name));
  if (missing.length) throw new UserError(`у новій версії потрібен домен для: ${missing.map((c) => c.name).join(", ")}`);

  const source = input.source?.trim();
  const config = source ? parseConfig(source) : instance.publicConfig ?? {};
  checkConfig(targetManifest.publicConfigSchema, config);

  // Версія і конфігурація міняються однією операцією зі спільними перевірками (ліцензія, підписка, ємність).
  const { revision } = await updateConfig(tx, instanceId, {
    productVersionId: target.id,
    source: source || JSON.stringify(instance.publicConfig ?? {}),
    forceUpgrade: true,
  });
  await tx.deployment.update({ where: { id: live.id }, data: { productVersionId: target.id, configRevision: revision } });
  await tx.deploymentEvent.create({
    data: {
      deploymentId: live.id,
      step: downgrade ? "downgrade" : "upgrade",
      ok: true,
      note: `${from} → ${target.version}: ${input.reason}`.slice(0, 200),
    },
  });
  return { from, to: target.version, downgrade, revision };
}
