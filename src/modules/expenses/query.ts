import type { ExpenseCategory } from "../../generated/prisma/client";
import { db } from "../../lib/db";
import { PAGE_SIZE, pageCount } from "../../lib/forms";
import { monthRange } from "../../lib/month";

type Filters = { page: number; month?: string; category?: ExpenseCategory; currency?: string };

export async function listExpenses({ page, month, category, currency }: Filters) {
  const where = { category, currency, spentOn: month ? monthRange(month) : undefined };
  const [rows, total, recorded] = await Promise.all([
    db.expense.findMany({
      where,
      orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    db.expense.count({ where }),
    db.expense.count(),
  ]);
  // recorded — усі записи без фільтрів: ключ для скидання форми після внесення.
  return { rows, total, pages: pageCount(total), recorded };
}
