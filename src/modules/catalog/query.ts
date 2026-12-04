import { db } from "../../lib/db";
import type { ProductStatus } from "../../generated/prisma/client";

export const PRODUCT_PAGE_SIZE = 20;

export async function listProducts({ page, q, status }: { page: number; q?: string; status?: ProductStatus }) {
  const where = {
    status,
    ...(q && {
      OR: [
        { slug: { contains: q, mode: "insensitive" as const } },
        { name: { contains: q, mode: "insensitive" as const } },
      ],
    }),
  };
  const [rows, total] = await Promise.all([
    db.product.findMany({
      where,
      orderBy: { slug: "asc" },
      skip: (page - 1) * PRODUCT_PAGE_SIZE,
      take: PRODUCT_PAGE_SIZE,
    }),
    db.product.count({ where }),
  ]);
  return { rows, total, pages: Math.max(1, Math.ceil(total / PRODUCT_PAGE_SIZE)) };
}

export const findProduct = (slug: string) =>
  db.product.findUnique({
    where: { slug },
    include: {
      versions: {
        orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
        select: { version: true, publishedAt: true, reason: true, sha256: true },
        take: 50,
      },
    },
  });

export const findVersion = (slug: string, version: string) =>
  db.productVersion.findFirst({ where: { version, product: { slug } } });
