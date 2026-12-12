import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pageParam } from "@/lib/forms";
import { formatMoney, currency } from "@/lib/money";
import { monthParam } from "@/lib/month";
import { requireOwner } from "@/modules/auth/guards";
import { listExpenses } from "@/modules/expenses/query";
import { CATEGORIES } from "@/modules/expenses/service";
import { ActionForm, Confirmation } from "../action-form";
import { Pager } from "../pager";
import { createExpense, voidExpense } from "./actions";

const CATEGORY_LABELS: Record<(typeof CATEGORIES)[number], string> = {
  HOSTING: "Хостинг",
  DOMAIN: "Домени",
  SOFTWARE: "Програми",
  MARKETING: "Реклама",
  SERVICES: "Послуги",
  FEES: "Комісії",
  TAX: "Податки",
  OTHER: "Інше",
};

const params = z.object({
  page: pageParam,
  month: monthParam,
  category: z.enum(CATEGORIES).optional().catch(undefined),
  currency: currency.optional().catch(undefined),
});

export default async function ExpensesPage({ searchParams }: PageProps<"/expenses">) {
  await requireOwner();
  const filters = params.parse(await searchParams);
  const { page, month, category } = filters;
  const { rows, total, pages, recorded } = await listExpenses(filters);
  const day = (value: Date) => value.toISOString().slice(0, 10);

  return (
    <>
      <main>
        <h1>Витрати</h1>

        <details className="add">
          <summary className="button primary">Внести витрату</summary>
          <p>Регулярні витрати вносьте щоразу окремо. Податки: лише фактично сплачені. Персональні дані в опис не вписуйте.</p>
          <ActionForm key={recorded} action={createExpense} submit="Внести">
            <input type="hidden" name="idempotencyKey" value={randomUUID()} />
            <label>
              Дата
              <input name="spentOn" type="date" required max={day(new Date())} />
            </label>
            <label>
              Сума
              <input name="amount" inputMode="decimal" required />
            </label>
            <label>
              Валюта (ISO 4217)
              <input name="currency" required minLength={3} maxLength={3} />
            </label>
            <label>
              Категорія
              <select name="category" required defaultValue="">
                <option value="" disabled>Оберіть</option>
                {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
              </select>
            </label>
            <label>
              Опис
              <input name="description" required maxLength={200} />
            </label>
          </ActionForm>
        </details>

        <h2>Записи</h2>
        <form action="/expenses">
          <label>
            Місяць
            <input name="month" type="month" defaultValue={month ?? ""} />
          </label>
          <label>
            Категорія
            <select name="category" defaultValue={category ?? ""}>
              <option value="">Усі</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </select>
          </label>
          <label>
            Валюта
            <input name="currency" defaultValue={filters.currency ?? ""} maxLength={3} />
          </label>
          <button>Показати</button>
        </form>
        <p>Знайдено: {total}.</p>
        <div className="scroll">
          <table>
            <thead><tr><th>Дата</th><th>Категорія</th><th>Опис</th><th>Сума</th><th>Стан</th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td>{day(e.spentOn)}</td>
                  <td>{CATEGORY_LABELS[e.category]}</td>
                  <td>{e.description}</td>
                  <td>{formatMoney(e.amountMinor, e.currency)} {e.currency}</td>
                  <td>
                    {e.voidedAt ? (
                      `анульовано: ${e.voidReason}`
                    ) : (
                      <details>
                        <summary>Анулювати</summary>
                        <ActionForm action={voidExpense} submit="Анулювати">
                          <input type="hidden" name="id" value={e.id} />
                          <Confirmation />
                        </ActionForm>
                      </details>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager path="/expenses" page={page} pages={pages} query={{ month, category, currency: filters.currency }} />
      </main>
    </>
  );
}
