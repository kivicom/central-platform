import Link from "next/link";
import { z } from "zod";
import { pageParam, searchText } from "@/lib/forms";
import { formatDay } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireOwner } from "@/modules/auth/guards";
import { listInvoices } from "@/modules/subscriptions/query";
import { Pager } from "../pager";
import { Status, statusText } from "../status";

const STATUSES = ["OPEN", "PAID", "VOID"] as const;
const params = z.object({ page: pageParam, q: searchText, status: z.enum(STATUSES).optional().catch(undefined) });

export default async function InvoicesPage({ searchParams }: PageProps<"/invoices">) {
  await requireOwner();
  const { page, q, status } = params.parse(await searchParams);
  const { rows, total, pages } = await listInvoices({ page, q, status });

  return (
    <>
      <main>
        <h1>Рахунки</h1>
        <form action="/invoices">
          <label>
            Номер або клієнт
            <input name="q" defaultValue={q ?? ""} maxLength={100} />
          </label>
          <label>
            Статус
            <select name="status" defaultValue={status ?? ""}>
              <option value="">Усі</option>
              {STATUSES.map((s) => <option key={s} value={s}>{statusText(s)}</option>)}
            </select>
          </label>
          <button>Знайти</button>
        </form>
        <p>Знайдено: {total}.</p>
        <div className="scroll">
          <table>
            <thead><tr><th>№</th><th>Клієнт</th><th>Сума</th><th>Статус</th><th>Виставлений</th></tr></thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id}>
                  <td><Link href={`/invoices/${i.id}`}>{i.number}</Link></td>
                  <td>{i.customer.businessName}</td>
                  <td>{formatMoney(i.amountMinor, i.currency)} {i.currency}</td>
                  <td><Status value={i.status} /></td>
                  <td>{formatDay(i.createdAt, i.customer.timezone)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager path="/invoices" page={page} pages={pages} query={{ q, status }} />
      </main>
    </>
  );
}
