import type { RecordStatus } from "../../generated/prisma/client";
import type { Tx } from "../../lib/db";
import { UserError } from "../../lib/errors";
import { formatMoney } from "../../lib/money";
import { checkFeatureSet, type Scope } from "../catalog/feature-set";
import { canonicalJson, type Manifest } from "../catalog/manifest";

export type Terms = {
  productVersionId: string;
  monthlyMinor: number;
  setupMinor: number;
  currency: string;
  features: Scope;
};

/**
 * Блокує продукт і тариф до кінця транзакції та повертає поточну версію manifest.
 * Порядок завжди продукт → тариф. Умовний UPDATE: паралельна публікація manifest
 * або архів продукту не пройдуть між перевіркою та записом.
 */
async function lockPlan(tx: Tx, planId: string) {
  const found = await tx.plan.findUnique({ where: { id: planId } });
  if (!found) throw new UserError("тариф не знайдено");
  const product = await tx.product.updateMany({
    where: { id: found.productId, status: "ACTIVE" },
    data: { status: "ACTIVE" },
  });
  if (!product.count) throw new UserError("продукт в архіві");
  const { count } = await tx.plan.updateMany({ where: { id: planId, status: "ACTIVE" }, data: { status: "ACTIVE" } });
  if (!count) throw new UserError("тариф в архіві");

  const plan = await tx.plan.findUniqueOrThrow({
    where: { id: planId },
    include: { draft: true, product: true },
  });
  const current = await tx.productVersion.findUniqueOrThrow({
    where: { productId_version: { productId: plan.productId, version: plan.product.manifestVersion } },
  });
  return { plan, current, manifest: current.manifest as Manifest };
}

function checkTerms(manifest: Manifest, features: Scope) {
  if (!Object.keys(features).length) throw new UserError("тариф потребує хоча б одну feature");
  checkFeatureSet(manifest, features);
}

export async function createPlan(tx: Tx, input: { productId: string; name: string }) {
  const { count } = await tx.product.updateMany({
    where: { id: input.productId, status: "ACTIVE" },
    data: { status: "ACTIVE" },
  });
  if (!count) throw new UserError("продукт не знайдено або він в архіві");
  if (await tx.plan.findUnique({ where: { productId_name: input } })) {
    throw new UserError("тариф з такою назвою вже є в цьому продукті");
  }
  return tx.plan.create({ data: input });
}

/** `revision` — та, яку власник бачив у формі (0: чернетки ще не було). */
export async function saveDraft(tx: Tx, planId: string, revision: number, terms: Terms) {
  const { plan, current, manifest } = await lockPlan(tx, planId);
  if ((plan.draft?.revision ?? 0) !== revision) throw new UserError("чернетка змінилася, оновіть сторінку");
  if (terms.productVersionId !== current.id) throw new UserError("вийшла нова версія manifest, оновіть сторінку");
  checkTerms(manifest, terms.features);
  await tx.planDraft.upsert({
    where: { planId },
    create: { planId, ...terms },
    update: { ...terms, revision: revision + 1 },
  });
  return { revision: revision + 1 };
}

export async function discardDraft(tx: Tx, planId: string) {
  const { count } = await tx.planDraft.deleteMany({ where: { planId } });
  if (!count) throw new UserError("чернетки немає");
}

export async function publishPlan(
  tx: Tx,
  planId: string,
  input: { revision: number; reason: string; userId: string },
) {
  const { plan, current, manifest } = await lockPlan(tx, planId);
  const { draft } = plan;
  if (!draft) throw new UserError("чернетки немає");
  if (draft.revision !== input.revision) throw new UserError("чернетка змінилася, оновіть сторінку");
  if (draft.productVersionId !== current.id) {
    throw new UserError(`чернетка створена для старої версії manifest, збережіть її на ${current.version}`);
  }
  const features = draft.features as Scope;
  checkTerms(manifest, features);

  const terms: Terms = {
    productVersionId: draft.productVersionId,
    monthlyMinor: draft.monthlyMinor,
    setupMinor: draft.setupMinor,
    currency: draft.currency,
    features,
  };
  const latest = plan.latestVersion ? await loadVersion(tx, planId, plan.latestVersion) : null;
  if (latest && canonicalJson(versionTerms(latest)) === canonicalJson(terms)) {
    throw new UserError("чернетка не відрізняється від останньої версії");
  }

  const version = plan.latestVersion + 1;
  const rows = await tx.productVersionFeature.findMany({
    where: { productVersionId: current.id },
    include: { feature: true },
  });
  await tx.planVersion.create({
    data: {
      productVersionId: terms.productVersionId,
      monthlyMinor: terms.monthlyMinor,
      setupMinor: terms.setupMinor,
      currency: terms.currency,
      planId,
      productId: plan.productId,
      version,
      reason: input.reason,
      publishedBy: input.userId,
      features: {
        create: rows.map(({ feature }) => {
          const value = features[feature.key];
          return {
            featureId: feature.id,
            enabled: value !== undefined,
            limit: typeof value === "number" ? value : null,
          };
        }),
      },
    },
  });
  await tx.plan.update({ where: { id: planId }, data: { latestVersion: version } });
  await tx.planDraft.delete({ where: { planId } });
  return { version };
}

export const loadVersion = (client: Tx, planId: string, version: number) =>
  client.planVersion.findUnique({
    where: { planId_version: { planId, version } },
    include: {
      productVersion: true,
      features: { include: { feature: true }, orderBy: { feature: { key: "asc" } } },
    },
  });

type LoadedVersion = NonNullable<Awaited<ReturnType<typeof loadVersion>>>;

type TermsSource = Pick<LoadedVersion, "productVersionId" | "monthlyMinor" | "setupMinor" | "currency"> & {
  features: { enabled: boolean; limit: number | null; feature: { key: string; type: "BOOLEAN" | "LIMIT" } }[];
};

export function versionTerms(version: TermsSource): Terms {
  return {
    productVersionId: version.productVersionId,
    monthlyMinor: version.monthlyMinor,
    setupMinor: version.setupMinor,
    currency: version.currency,
    features: Object.fromEntries(
      version.features
        .filter((f) => f.enabled)
        .map((f) => [f.feature.key, f.feature.type === "BOOLEAN" ? (true as const) : f.limit]),
    ),
  };
}

const limitText = (value: true | number | null) => (value === true ? "увімкнено" : (value ?? "без обмеження"));

/** Що побачить власник перед публікацією. */
export function diffTerms(before: Terms, after: Terms): string[] {
  const price = (t: Terms, minor: number) => `${formatMoney(minor, t.currency)} ${t.currency}`;
  const changes: string[] = [];
  for (const [label, key] of [["на місяць", "monthlyMinor"], ["підключення", "setupMinor"]] as const) {
    const [a, b] = [price(before, before[key]), price(after, after[key])];
    if (a !== b) changes.push(`${label}: ${a} → ${b}`);
  }
  if (before.productVersionId !== after.productVersionId) changes.push("інша версія manifest");
  for (const key of Object.keys({ ...before.features, ...after.features }).sort()) {
    const [a, b] = [before.features[key], after.features[key]];
    if (a === undefined) changes.push(`${key}: додано`);
    else if (b === undefined) changes.push(`${key}: вимкнено`);
    else if (a !== b) changes.push(`${key}: ${limitText(a)} → ${limitText(b)}`);
  }
  return changes;
}

export async function setPlanStatus(tx: Tx, id: string, status: RecordStatus) {
  const plan = await tx.plan.findUnique({ where: { id }, include: { product: true } });
  if (!plan) throw new UserError("тариф не знайдено");
  if (status === "ACTIVE" && plan.product.status !== "ACTIVE") throw new UserError("продукт в архіві");
  const { count } = await tx.plan.updateMany({ where: { id, status: { not: status } }, data: { status } });
  if (!count) throw new UserError("статус уже встановлений");
}
