import type { RecordStatus } from "../../generated/prisma/client";
import { db } from "../../lib/db";
import { PAGE_SIZE, pageCount } from "../../lib/forms";

export async function listPlans({ page, q, status, product }: { page: number; q?: string; status?: RecordStatus; product?: string }) {
  const where = {
    status,
    ...(product && { product: { slug: product } }),
    ...(q && { name: { contains: q, mode: "insensitive" as const } }),
  };
  const [rows, total] = await Promise.all([
    db.plan.findMany({
      where,
      orderBy: [{ name: "asc" }, { id: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { product: true, draft: true },
    }),
    db.plan.count({ where }),
  ]);
  // Ціна останньої версії кожного тарифу на сторінці, одним запитом.
  const published = rows.filter((p) => p.latestVersion);
  const versions = published.length
    ? await db.planVersion.findMany({
        where: { OR: published.map((p) => ({ planId: p.id, version: p.latestVersion })) },
      })
    : [];
  const latest = new Map(versions.map((v) => [v.planId, v]));
  return { rows: rows.map((p) => ({ ...p, latest: latest.get(p.id) })), total, pages: pageCount(total) };
}

export const findPlan = (id: string) =>
  db.plan.findUnique({ where: { id }, include: { product: true, draft: true } });

export async function listVersions(planId: string, page: number) {
  const [rows, total] = await Promise.all([
    db.planVersion.findMany({
      where: { planId },
      orderBy: { version: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { productVersion: { select: { version: true } } },
    }),
    db.planVersion.count({ where: { planId } }),
  ]);
  return { rows, total, pages: pageCount(total) };
}

export const currentManifest = (productId: string, version: string) =>
  db.productVersion.findUniqueOrThrow({ where: { productId_version: { productId, version } } });

export const productOptions = () =>
  db.product.findMany({ orderBy: { slug: "asc" }, take: 200, select: { id: true, slug: true, name: true, status: true } });
