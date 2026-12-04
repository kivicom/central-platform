import type { Prisma } from "../../generated/prisma/client";
import type { Tx } from "../../lib/db";
import { diffManifests } from "./diff";
import { compareVersions, type Manifest } from "./manifest";

/** Очікувана помилка: її текст можна показати власнику. */
export class CatalogError extends Error {
  constructor(public errors: string[]) {
    super(errors.join("; "));
  }
}

/**
 * Перевірки проти вже збереженого каталогу. `targetSlug` порожній при реєстрації.
 */
export async function planPublication(client: Tx, manifest: Manifest, targetSlug: string) {
  if (targetSlug && manifest.slug !== targetSlug) {
    throw new CatalogError([`slug у manifest має бути ${targetSlug}: його не можна змінити`]);
  }
  const product = await client.product.findUnique({
    where: { slug: manifest.slug },
    include: { features: true },
  });
  if (!targetSlug) {
    if (product) throw new CatalogError([`продукт ${manifest.slug} уже зареєстрований`]);
    return { product: null, changes: [] as string[] };
  }
  if (!product) throw new CatalogError([`продукт ${targetSlug} не знайдений`]);
  if (product.status !== "ACTIVE") throw new CatalogError(["продукт в архіві"]);
  if (compareVersions(manifest.version, product.manifestVersion) <= 0) {
    throw new CatalogError([`version має бути більшою за ${product.manifestVersion}`]);
  }
  const types = new Map(product.features.map((f) => [f.key, f.type]));
  const retyped = manifest.features.filter((f) => types.has(f.key) && types.get(f.key) !== typeEnum(f.type));
  if (retyped.length) {
    throw new CatalogError(retyped.map((f) => `feature ${f.key}: type не можна змінити, потрібен новий key`));
  }
  const current = await client.productVersion.findUniqueOrThrow({
    where: { productId_version: { productId: product.id, version: product.manifestVersion } },
  });
  return { product, changes: diffManifests(current.manifest as Manifest, manifest) };
}

const typeEnum = (type: "boolean" | "limit") => (type === "boolean" ? "BOOLEAN" : "LIMIT");

type Publication = {
  manifest: Manifest;
  sha256: string;
  targetSlug: string;
  /** Версія, яку власник бачив у preview. */
  expectedVersion: string;
  reason: string;
  userId: string;
};

export async function publishVersion(tx: Tx, input: Publication) {
  const { manifest, targetSlug } = input;
  const { product: existing } = await planPublication(tx, manifest, targetSlug);

  let productId: string;
  if (existing) {
    // Умовний UPDATE блокує рядок: з двох паралельних публікацій пройде одна.
    const { count } = await tx.product.updateMany({
      where: { id: existing.id, manifestVersion: input.expectedVersion, status: "ACTIVE" },
      data: { manifestVersion: manifest.version, name: manifest.name },
    });
    if (!count) throw new CatalogError(["продукт змінився після перевірки, перевірте manifest ще раз"]);
    productId = existing.id;
  } else {
    const created = await tx.product.create({
      data: { slug: manifest.slug, name: manifest.name, manifestVersion: manifest.version },
    });
    productId = created.id;
  }

  await tx.feature.createMany({
    data: manifest.features.map((f) => ({ productId, key: f.key, type: typeEnum(f.type) })),
    skipDuplicates: true,
  });
  const ids = new Map(
    (await tx.feature.findMany({ where: { productId } })).map((f) => [f.key, f.id]),
  );
  await tx.productVersion.create({
    data: {
      productId,
      version: manifest.version,
      // Пройшов JSON.parse, тому серіалізується.
      manifest: manifest as Prisma.InputJsonValue,
      sha256: input.sha256,
      reason: input.reason,
      publishedBy: input.userId,
      features: {
        create: manifest.features.map((f) => ({
          featureId: ids.get(f.key)!,
          defaultEnabled: f.type === "boolean" ? f.default : null,
          defaultLimit: f.type === "limit" ? f.default : null,
          dependencies: f.dependencies,
        })),
      },
    },
  });
  return { productId, isNew: !existing };
}
