import { createHash } from "node:crypto";
import type { Claims, Mode, Status } from "../../../packages/sdk/src/index";
import { db, type Tx } from "../../lib/db";
import { canonicalJson, type Manifest } from "../catalog/manifest";
import type { Scope } from "../catalog/feature-set";
import { accessEnd, accessMode, stateAt, type Facts } from "../subscriptions/state";
import { termAt } from "../subscriptions/terms";
import { signingKey, signToken } from "./signing";

export const TTL_MS = 24 * 3_600_000;

/** Момент, коли без нових подій режим FULL зміниться на SAFE. */
function accessLossAt(s: Facts): Date {
  if (!s.paidThrough) return s.trialEndsAt!;
  return s.cancelAtPeriodEnd ? s.paidThrough : s.graceUntil!;
}

function featureMaps(manifest: Manifest, scope: Scope) {
  const features: Record<string, boolean> = {};
  const limits: Record<string, number | null> = {};
  for (const { key, type } of manifest.features) {
    features[key] = Object.hasOwn(scope, key);
    if (type === "limit" && features[key]) limits[key] = scope[key] as number | null;
  }
  return { features, limits };
}

type Content = {
  productSlug: string;
  planVersionId: string | null;
  status: Status;
  mode: Mode;
  features: Record<string, boolean>;
  limits: Record<string, number | null>;
  lossAt: string | null;
};

// Запити послідовні: у транзакції кілька include Prisma виконує паралельно на одному з'єднанні.
async function contentAt(tx: Tx, instanceId: string, now: Date): Promise<Content> {
  const instance = await tx.instance.findUniqueOrThrow({ where: { id: instanceId } });
  const product = await tx.product.findUniqueOrThrow({ where: { id: instance.productId } });
  const version = await tx.productVersion.findUniqueOrThrow({ where: { id: instance.productVersionId } });
  const manifest = version.manifest as Manifest;
  const base = { productSlug: product.slug, planVersionId: null, lossAt: null };

  const license = await tx.license.findFirst({ where: { instanceId, revokedAt: null } });
  if (license?.mode === "PERPETUAL") {
    return { ...base, status: "PERPETUAL", mode: "FULL", ...featureMaps(manifest, license.scope as Scope) };
  }

  const subscription = await tx.subscription.findFirst({ where: { instanceId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const status: Status = subscription ? stateAt(subscription, now) : "NONE";
  if (!subscription || status === "NONE" || status === "PENDING") {
    return { ...base, status, mode: "SAFE", ...featureMaps(manifest, {}) };
  }

  const mode = accessMode(status);
  const terms = await tx.subscriptionTerm.findMany({ where: { subscriptionId: subscription.id }, orderBy: { seq: "desc" } });
  // У SAFE — умови, які реально діяли: тариф, запланований з кінця періоду, ще не придбаний.
  const end = subscription.endedAt ?? accessEnd(subscription);
  const at = mode === "SAFE" && end && end <= now ? new Date(end.getTime() - 1) : now;
  const { planVersionId } = termAt(terms, at);
  const rows = await tx.planFeature.findMany({ where: { planVersionId, enabled: true } });
  const keys = await tx.feature.findMany({ where: { id: { in: rows.map((r) => r.featureId) } } });
  const scope: Scope = {};
  for (const row of rows) {
    const feature = keys.find((k) => k.id === row.featureId)!;
    scope[feature.key] = feature.type === "BOOLEAN" ? true : row.limit;
  }
  return {
    ...base,
    planVersionId,
    status,
    mode,
    lossAt: mode === "FULL" ? accessLossAt(subscription).toISOString() : null,
    ...featureMaps(manifest, scope),
  };
}

/** Рядок стану блокується до обчислення вмісту: старіший вміст не отримає більшу revision. */
async function nextRevision(tx: Tx, instanceId: string, now: Date) {
  await tx.entitlementState.createMany({ data: { instanceId, revision: 0, contentHash: "" }, skipDuplicates: true });
  await tx.entitlementState.updateMany({ where: { instanceId }, data: { revision: { increment: 0 } } });
  const state = await tx.entitlementState.findUniqueOrThrow({ where: { instanceId } });
  const content = await contentAt(tx, instanceId, now);
  const contentHash = createHash("sha256").update(canonicalJson(content)).digest("hex");
  let revision = Number(state.revision);
  if (contentHash !== state.contentHash) {
    // Не менше за unix-час: після відновлення БД із backup revision не відкотиться назад.
    revision = Math.max(revision + 1, Math.floor(now.getTime() / 1000));
    await tx.entitlementState.update({ where: { instanceId }, data: { revision, contentHash } });
  }
  return { content, revision };
}

export async function currentEntitlements(instanceId: string, now = new Date()) {
  // Без ключа не змінюємо стан.
  const { kid } = signingKey();
  const { content, revision } = await db.$transaction((tx) => nextRevision(tx, instanceId, now));
  const { lossAt, productSlug, planVersionId, status, mode, features, limits } = content;
  const claims: Claims = {
    schemaVersion: 1,
    instanceId,
    productSlug,
    planVersionId,
    revision,
    status,
    mode,
    features,
    limits,
    issuedAt: now.toISOString(),
  };
  const perpetual = status === "PERPETUAL";
  if (!perpetual) {
    const ttl = now.getTime() + TTL_MS;
    claims.expiresAt = new Date(lossAt ? Math.min(ttl, Date.parse(lossAt)) : ttl).toISOString();
  }
  return {
    claims,
    token: () => signToken(perpetual ? "offline-license" : "entitlement-snapshot", claims),
    // Номер години в ETag: 304 не дає snapshot застаріти до кінця TTL.
    etag: `"${revision}.${kid}.${Math.floor(now.getTime() / 3_600_000)}"`,
  };
}
