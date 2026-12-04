import type { RecordStatus } from "../../generated/prisma/client";
import { db } from "../../lib/db";
import { PAGE_SIZE, pageCount } from "../../lib/forms";

export async function listCustomers({ page, q, status }: { page: number; q?: string; status?: RecordStatus }) {
  const where = {
    status,
    ...(q && {
      OR: [
        { businessName: { contains: q, mode: "insensitive" as const } },
        { email: { contains: q, mode: "insensitive" as const } },
      ],
    }),
  };
  const [rows, total] = await Promise.all([
    db.customer.findMany({
      where,
      orderBy: [{ businessName: "asc" }, { id: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    db.customer.count({ where }),
  ]);
  return { rows, total, pages: pageCount(total) };
}

export const findCustomer = (id: string) => db.customer.findUnique({ where: { id } });
