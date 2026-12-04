import type { RecordStatus } from "../../generated/prisma/client";
import { db } from "../../lib/db";
import { PAGE_SIZE, pageCount } from "../../lib/forms";
import { liveCredentials } from "./credentials";

type Filter = { page: number; q?: string; status?: RecordStatus; product?: string; customerId?: string };

export async function listInstances({ page, q, status, product, customerId }: Filter) {
  const where = {
    status,
    customerId,
    ...(product && { product: { slug: product } }),
    ...(q && {
      OR: [
        { name: { contains: q, mode: "insensitive" as const } },
        { domains: { some: { hostname: { contains: q.toLowerCase() } } } },
      ],
    }),
  };
  const [rows, total] = await Promise.all([
    db.instance.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        customer: { select: { businessName: true } },
        product: { select: { slug: true } },
        productVersion: { select: { version: true } },
      },
    }),
    db.instance.count({ where }),
  ]);
  return { rows, total, pages: pageCount(total) };
}

export const findInstance = (id: string) =>
  db.instance.findUnique({
    where: { id },
    include: {
      customer: true,
      product: {
        include: {
          versions: { orderBy: [{ publishedAt: "desc" }, { id: "desc" }], select: { id: true, version: true }, take: 50 },
        },
      },
      productVersion: true,
      heartbeat: true,
      // Hash на сторінку не потрапляє.
      credentials: {
        where: liveCredentials(),
        orderBy: { createdAt: "desc" },
        select: { id: true, prefix: true, createdAt: true, expiresAt: true },
      },
      licenses: { orderBy: { issuedAt: "desc" }, take: 20 },
      domains: { orderBy: { hostname: "asc" } },
    },
  });
