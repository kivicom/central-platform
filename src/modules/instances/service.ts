import { Prisma, type LicenseMode, type RecordStatus } from "../../generated/prisma/client";
import type { Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";
import { canonicalJson, type Manifest } from "../catalog/manifest";
import { versionTerms } from "../plans/service";
import { checkFeatureSet } from "../catalog/feature-set";
import { liveWhere } from "../subscriptions/state";
import { compatibleVersion, termAt } from "../subscriptions/terms";
import { lockCustomer } from "../customers/service";
import { checkConfig, parseConfig } from "./config";
import { normalizeHostname } from "./hostname";
import { checkScope, type Scope } from "./license";
import { assertCapacity } from "../servers/service";

/** Блокує активний instance до кінця транзакції: зміни одного instance йдуть по черзі. */
export async function lockInstance(tx: Tx, id: string) {
  const { count } = await tx.instance.updateMany({ where: { id, status: "ACTIVE" }, data: { status: "ACTIVE" } });
  if (!count) throw new UserError("instance не знайдено або він в архіві");
  return tx.instance.findUniqueOrThrow({
    where: { id },
    include: { productVersion: true, licenses: { where: { revokedAt: null } } },
  });
}

export async function createInstance(tx: Tx, input: { customerId: string; productId: string; name: string }) {
  await lockCustomer(tx, input.customerId);
  const product = await tx.product.findUnique({ where: { id: input.productId } });
  if (product?.status !== "ACTIVE") throw new UserError("продукт не знайдено або він в архіві");
  const version = await tx.productVersion.findUniqueOrThrow({
    where: { productId_version: { productId: product.id, version: product.manifestVersion } },
  });
  const instance = await tx.instance.create({ data: { ...input, productVersionId: version.id } });
  return { id: instance.id, version: version.version };
}

/** Версія manifest і публічна конфігурація змінюються разом: конфігурація має пройти нову схему. */
export async function updateConfig(tx: Tx, id: string, input: { productVersionId: string; source: string; forceUpgrade?: boolean }) {
  const instance = await lockInstance(tx, id);
  const version = await tx.productVersion.findFirst({
    where: { id: input.productVersionId, productId: instance.productId },
  });
  if (!version) throw new UserError("версія не належить продукту");
  const manifest = version.manifest as Manifest;

  const live = await tx.deployment.findFirst({ where: { instanceId: id, status: { not: "ROLLED_BACK" } } });
  if (live && live.status !== "SUCCEEDED") throw new UserError("триває розгортання: завершіть або відкотіть його");
  if (live && version.id !== instance.productVersionId && !input.forceUpgrade) {
    throw new UserError("версію розгорнутого instance змінити не можна: спершу відкотіть розгортання");
  }

  const source = input.source.trim();
  if (!source && instance.publicConfig !== null) throw new UserError("задану конфігурацію не можна очистити");
  const config = source ? parseConfig(source) : null;
  if (config) checkConfig(manifest.publicConfigSchema, config);
  if (version.id === instance.productVersionId && canonicalJson(config) === canonicalJson(instance.publicConfig)) {
    throw new UserError("нічого не змінилося");
  }
  const license = instance.licenses[0];
  if (license?.mode === "PERPETUAL") checkScope(manifest, license.scope as Scope);

  await checkSubscriptionTerms(tx, id, manifest);

  const revision = instance.configRevision + 1;
  await tx.instance.update({
    where: { id },
    data: {
      productVersionId: version.id,
      publicConfig: (config as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
      configRevision: revision,
    },
  });
  if (instance.serverId) await assertCapacity(tx, instance.serverId);
  return { revision, version: version.version };
}

/** Нова версія manifest має підтримувати чинні й заплановані умови підписки. */
async function checkSubscriptionTerms(tx: Tx, instanceId: string, manifest: Manifest) {
  const now = new Date();
  const subscription = await tx.subscription.findFirst({
    where: { ...liveWhere(now), instanceId },
    include: { terms: { orderBy: { seq: "desc" } } },
  });
  if (!subscription) return;
  const { terms } = subscription;
  const future = terms.filter((t) => t.effectiveFrom > now).map((t) => termAt(terms, t.effectiveFrom));
  for (const id of new Set([termAt(terms, now), ...future].map((t) => t.planVersionId))) {
    checkFeatureSet(manifest, versionTerms(await compatibleVersion(tx, id)).features);
  }
}

export async function setLicense(tx: Tx, id: string, mode: LicenseMode, scope: Scope) {
  const instance = await lockInstance(tx, id);
  if (mode === "PERPETUAL") checkScope(instance.productVersion.manifest as Manifest, scope);
  if (mode === "PERPETUAL" && (await tx.subscription.count({ where: { ...liveWhere(new Date()), instanceId: id } }))) {
    throw new UserError("спершу завершіть підписку");
  }
  const next = mode === "PERPETUAL" ? scope : {};
  const current = instance.licenses[0];
  if (current?.mode === mode && canonicalJson(current.scope) === canonicalJson(next)) {
    throw new UserError("така ліцензія вже чинна");
  }
  await tx.license.updateMany({ where: { instanceId: id, revokedAt: null }, data: { revokedAt: new Date() } });
  await tx.license.create({ data: { instanceId: id, mode, scope: next } });
}

export async function setInstanceStatus(tx: Tx, id: string, status: RecordStatus) {
  const instance = await tx.instance.findUnique({ where: { id } });
  if (!instance) throw new UserError("instance не знайдено");
  if (status === "ACTIVE") await lockCustomer(tx, instance.customerId);
  const { count } = await tx.instance.updateMany({ where: { id, status: { not: status } }, data: { status } });
  if (!count) throw new UserError("статус уже встановлений");
  if (status === "ACTIVE" && instance.serverId) await assertCapacity(tx, instance.serverId);
  if (status === "ARCHIVED") {
    if (await tx.subscription.count({ where: { ...liveWhere(new Date()), instanceId: id } })) {
      throw new UserError("спершу завершіть підписку");
    }
    if (await tx.deployment.count({ where: { instanceId: id, status: { not: "ROLLED_BACK" } } })) {
      throw new UserError("спершу відкотіть розгортання");
    }
    await tx.instanceCredential.updateMany({ where: { instanceId: id, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}

export async function addDomain(tx: Tx, instanceId: string, input: string, component?: string) {
  const hostname = normalizeHostname(input);
  const instance = await lockInstance(tx, instanceId);
  if (component) {
    const { components } = instance.productVersion.manifest as Manifest;
    if (!components.some((c) => c.name === component && "domain" in c && c.domain)) {
      throw new UserError(`компонент ${component} не має домену`);
    }
    if (await tx.domain.findFirst({ where: { instanceId, component } })) {
      throw new UserError(`для ${component} домен уже задано`);
    }
  }
  if (await tx.domain.findUnique({ where: { hostname } })) throw new UserError(`домен ${hostname} уже зайнятий`);
  const { id } = await tx.domain.create({ data: { instanceId, hostname, component: component || null } });
  return { id, hostname };
}

export async function removeDomain(tx: Tx, instanceId: string, domainId: string) {
  const domain = await tx.domain.findFirst({ where: { id: domainId, instanceId } });
  if (!domain) throw new UserError("домен не знайдено");
  if (domain.component && (await tx.deployment.count({ where: { instanceId, status: { not: "ROLLED_BACK" } } }))) {
    throw new UserError("домен використовує розгортання: спершу відкотіть його");
  }
  await tx.domain.delete({ where: { id: domain.id } });
  return domain;
}
